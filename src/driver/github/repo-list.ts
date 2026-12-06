import type { Github, GithubFailure, RepoSummary } from "../../lib/github/github.ts";
import type { AccessView, Annotation, RepoList } from "../../shared/protocol.ts";
import { DONE } from "../report/failure.ts";
import { extended, isFresh, keptOf, pageOf, pagesOf, retried, type Listed, type Pages, type Retry } from "./pages.ts";
import { NO_PR_READ } from "../report/words.ts";

/** The start view's list: a failure, or its pages once the first has come. */
type Listing = Retry & { at: number; failure: Annotation | null; pages: Pages<RepoSummary> | null };

/** GitHub's owner and repository names ignore case. */
export const sameRepo = (r: { owner: string; name: string }, owner: string, name: string): boolean => r.owner.toLowerCase() === owner.toLowerCase() && r.name.toLowerCase() === name.toLowerCase();

type RepoListDeps = { github: Pick<Github, "repos">; access: () => AccessView; changed: () => void; now: () => number; failureOf: (failure: GithubFailure) => Annotation };

export const createRepoList = ({ github, access, changed, now, failureOf }: RepoListDeps) => {
    const state: { listing: Listing | null } = { listing: null };

    const reload = async (): Promise<Listed> => {
        if (access().state !== "saved") return DONE;
        const before = state.listing?.pages ? state.listing : null;
        const mine: Listing = { at: now(), failure: null, pages: keptOf(before?.pages ?? null), retry: null };
        state.listing = mine;
        changed();
        const answer = await github.repos(null);
        if (state.listing !== mine) return DONE;
        if (!answer.ok) {
            // A failed read again keeps the rows, as old as they were, so their screen coming back tries again.
            Object.assign(mine, before ? { at: before.at, retry: reload } : { failure: failureOf(answer.error) });
            changed();
            return before ? answer : DONE;
        }
        mine.pages = pagesOf(answer.value);
        changed();
        return DONE;
    };

    const refresh = (): Promise<Listed> => (state.listing && isFresh(state.listing.at, state.listing.failure, now()) ? Promise.resolve(DONE) : reload());

    const nextPage = async (): Promise<Listed> => {
        const mine = state.listing;
        const pages = mine?.pages;
        if (!mine || !pages?.cursor || pages.loading) return DONE;
        pages.loading = true;
        changed();
        const answer = await github.repos(pages.cursor);
        if (state.listing !== mine || mine.pages !== pages) return DONE;
        mine.pages = answer.ok ? extended(pages, answer.value, (r) => `${r.owner}/${r.name}`) : { ...pages, loading: false };
        changed();
        return answer.ok ? DONE : answer;
    };

    return {
        list: (): RepoList | null => {
            if (access().state !== "saved" || !state.listing) return null;
            if (state.listing.failure) return { status: "failed", failure: state.listing.failure };
            const { pages } = state.listing;
            if (!pages) return { status: "loading" };
            return { status: "ready", notice: pages.rows.some((r) => r.open === null) ? NO_PR_READ : null, ...pageOf(pages, pages.rows) };
        },
        refresh,
        reload,
        /** The listed repository named so, if any: what it says of itself shows while its PRs load. */
        find: (owner: string, name: string): RepoSummary | undefined => state.listing?.pages?.rows.find((r) => sameRepo(r, owner, name)),
        more: async (): Promise<Listed> => (state.listing ? retried(state.listing, nextPage) : DONE),
        retry: () => (state.listing?.retry ?? reload)(),
        clear: () => {
            state.listing = null;
        },
    };
};
