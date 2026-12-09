import type { Github, GithubFailure, PrSummary, RepoSummary } from "../../lib/github/github.ts";
import { closedOrder } from "../../lib/github/pr-order.ts";
import { segments } from "../../lib/render/segments.ts";
import type { Annotation, PrList, PrRow, RepoPage } from "../../shared/protocol.ts";
import { DONE } from "../report/failure.ts";
import { extended, isFresh, keptOf, pageOf, pagesOf, retried, type Listed, type Pages, type Retry } from "./pages.ts";
import { sameRepo } from "../../lib/github/pr-ref.ts";
import { ago } from "../report/when.ts";

/** Closed rows a fetch should bring to show before the driver waits for Show more. */
const CLOSED_WANTED = 20;
/** Closed pages the driver fetches on its own in a row, when too few rows show. */
const AUTO_PAGES = 2;

/** The repository the reader is in, and its two groups once the first page of each has come. */
type Repository = Retry & { owner: string; name: string; private: boolean; at: number; failure: Annotation | null; open: Pages<PrSummary> | null; closed: Pages<PrSummary> | null };

export type Group = "open" | "closed";

/** `opened 2 days ago`, `merged yesterday`, `closed Nov 30`. */
const whenOf = (pr: PrSummary, now: number): string => {
    if (pr.state === "merged") return `merged ${ago(pr.closedAt ?? pr.updatedAt, now)}`;
    if (pr.state === "closed") return `closed ${ago(pr.closedAt ?? pr.updatedAt, now)}`;
    return `opened ${ago(pr.createdAt, now)}`;
};

const rowOf = (pr: PrSummary, now: number): PrRow => ({ number: pr.number, title: segments(pr.title), author: pr.author, state: pr.state, when: whenOf(pr, now) });

const prList = (r: Repository, now: number): PrList => {
    if (r.failure) return { status: "failed", failure: r.failure };
    if (!r.open || !r.closed) return { status: "loading" };
    const closed = closedOrder(r.closed.rows, r.closed.cursor !== null).shown;
    return { status: "ready", open: pageOf(r.open, r.open.rows.map((pr) => rowOf(pr, now))), closed: pageOf(r.closed, closed.map((pr) => rowOf(pr, now))) };
};

/** `known` is the start view's row for a repository, which says whether it is private while its PRs load. */
type RepoPrsDeps = {
    github: Pick<Github, "repoPrs">;
    changed: () => void;
    now: () => number;
    failureOf: (failure: GithubFailure) => Annotation;
    known: (owner: string, name: string) => RepoSummary | undefined;
};

export const createRepoPrs = ({ github, changed, now, failureOf, known }: RepoPrsDeps) => {
    const state: { repository: Repository | null } = { repository: null };

    /** The next page of one group, or GitHub's failure; an answer for a repository the reader has left, or rows read again since, is dropped. */
    const fetchGroup = async (mine: Repository, group: Group): Promise<Listed> => {
        const pages = mine[group];
        if (!pages?.cursor || pages.loading) return DONE;
        pages.loading = true;
        changed();
        const answer = await github.repoPrs(mine.owner, mine.name, { [group]: pages.cursor });
        if (state.repository !== mine || mine[group] !== pages) return DONE;
        const next = answer.ok ? answer.value[group] : undefined;
        mine[group] = next ? extended(pages, next, (pr) => pr.number) : { ...pages, loading: false };
        changed();
        return answer.ok ? DONE : answer;
    };

    /** Asks for the next closed page on its own, at most twice in a row, while fewer than `wanted` closed rows show; a failed page ends it. */
    const settleClosed = async (mine: Repository, wanted: number, auto: number): Promise<void> => {
        const closed = mine.closed;
        if (state.repository !== mine || !closed?.cursor || auto >= AUTO_PAGES || closedOrder(closed.rows, true).shown.length >= wanted) return;
        const fetched = await fetchGroup(mine, "closed");
        if (!fetched.ok) return console.warn("[pr-blackboard] couldn't read more closed PRs", fetched.error);
        await settleClosed(mine, wanted, auto + 1);
    };

    const showing = (owner: string, name: string): Repository | null => (state.repository && sameRepo(state.repository, owner, name) ? state.repository : null);

    /** Reads a repository's PRs from their first page; the same repository's rows read before stay on screen meanwhile. */
    const read = async (owner: string, name: string): Promise<Listed> => {
        const shown = showing(owner, name);
        const before = shown?.open && shown.closed ? shown : null;
        const mine: Repository = {
            owner,
            name,
            private: before?.private ?? known(owner, name)?.private ?? false,
            at: now(),
            failure: null,
            open: keptOf(before?.open ?? null),
            closed: keptOf(before?.closed ?? null),
            retry: null,
        };
        state.repository = mine;
        changed();
        const answer = await github.repoPrs(owner, name, { open: null, closed: null });
        if (state.repository !== mine) return DONE;
        if (!answer.ok) {
            Object.assign(mine, before ? { at: before.at, retry: () => read(owner, name) } : { failure: failureOf(answer.error) });
            changed();
            return before ? answer : DONE;
        }
        const { value } = answer;
        Object.assign(mine, { private: value.private, open: value.open ? pagesOf(value.open) : null, closed: value.closed ? pagesOf(value.closed) : null });
        changed();
        await settleClosed(mine, CLOSED_WANTED, 0);
        return DONE;
    };

    /** A group's next page; for closed rows, as many more pages as it takes to show `CLOSED_WANTED` more, at most `AUTO_PAGES`. */
    const nextPrs = async (mine: Repository, group: Group): Promise<Listed> => {
        if (group === "open") return fetchGroup(mine, "open");
        const shown = mine.closed ? closedOrder(mine.closed.rows, mine.closed.cursor !== null).shown.length : 0;
        const fetched = await fetchGroup(mine, "closed");
        if (!fetched.ok) return fetched;
        await settleClosed(mine, shown + CLOSED_WANTED, 0);
        return DONE;
    };

    return {
        page: (owner: string, name: string): RepoPage => {
            const r = showing(owner, name);
            if (r) return { owner: r.owner, name: r.name, private: r.private, prs: prList(r, now()) };
            return { owner, name, private: known(owner, name)?.private ?? false, prs: { status: "loading" } };
        },
        enter: async (owner: string, name: string): Promise<Listed> => {
            const r = showing(owner, name);
            if (r && isFresh(r.at, r.failure, now())) return DONE;
            return read(owner, name);
        },
        more: async (group: Group): Promise<Listed> => {
            const mine = state.repository;
            return mine ? retried(mine, () => nextPrs(mine, group)) : DONE;
        },
        retry: async (): Promise<Listed> => {
            const mine = state.repository;
            return mine ? (mine.retry ?? (() => read(mine.owner, mine.name)))() : DONE;
        },
        clear: () => {
            state.repository = null;
        },
    };
};
