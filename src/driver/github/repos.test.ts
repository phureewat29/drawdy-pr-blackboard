import { describe, expect, it, jest } from "@jest/globals";
import type { Github, GithubFailure, Paged, PrState, PrSummary, RepoSummary } from "../../lib/github/github.ts";
import type { RepoPrs } from "../../lib/github/answers.ts";
import { err, ok, type Result } from "../../lib/core/result.ts";
import type { AccessView } from "../../shared/protocol.ts";
import { gate } from "../../test/suite.ts";
import { invariant } from "../../vendor/es-toolkit.ts";
import { createRepos, type Repos } from "./repos.ts";

const billingPrs = (repos: Repos) => {
    const { prs } = repos.page("acme", "billing");
    if (prs.status !== "ready") throw new Error(`acme/billing's PRs are ${prs.status}`);
    return prs;
};

const SAVED: AccessView = { state: "saved", login: "mira", busy: null, error: null };
const DOWN: GithubFailure = { kind: "network" };
const T0 = Date.UTC(2026, 11, 6, 12);

const pr = (number: number, opened: number): PrSummary => {
    const at = new Date(T0 - opened * 3_600_000).toISOString();
    return { number, title: `Change ${number}`, author: "mira", state: "open", createdAt: at, updatedAt: at, closedAt: null };
};

/**
 * acme's repositories, two to begin with; acme/billing has 60 open PRs, a page and a bit. `fail` makes every read
 * reject; `hold` keeps every answer back until `release`.
 */
const fakeGithub = () => {
    const calls: string[] = [];
    const answers = { fail: false };
    const held = gate();
    const repo: RepoSummary[] = [
        { owner: "acme", name: "billing", private: true, open: 60 },
        { owner: "acme", name: "web", private: false, open: 0 },
    ];
    const open = Array.from({ length: 60 }, (_, i) => pr(500 - i, i + 1));
    const github: Pick<Github, "repos" | "repoPrs"> = {
        repos: async (cursor) => {
            calls.push(`repos ${cursor}`);
            const rows = [...repo];
            await held.pass();
            if (answers.fail) return err(DOWN);
            return ok({ rows, total: rows.length, cursor: null });
        },
        repoPrs: async (owner, name, want) => {
            calls.push(`prs ${owner}/${name} ${JSON.stringify(want)}`);
            await held.pass();
            if (answers.fail) return err(DOWN);
            const from = Number(want.open ?? 0);
            return ok({
                private: name === "billing",
                ...(want.open !== undefined ? { open: { rows: open.slice(from, from + 50), total: open.length, cursor: from + 50 < open.length ? String(from + 50) : null } } : {}),
                ...(want.closed !== undefined ? { closed: { rows: [], total: 0, cursor: null } } : {}),
            });
        },
    };
    return {
        github,
        calls,
        repo,
        open,
        fail: (yes: boolean) => (answers.fail = yes),
        hold: held.close,
        release: held.open,
    };
};

const setup = (access: AccessView = SAVED) => {
    const net = fakeGithub();
    const clock = { now: T0 };
    const repos = createRepos({ github: net.github, access: () => access, changed: () => undefined, now: () => clock.now });
    return { ...net, repos, later: (ms: number) => (clock.now += ms) };
};

describe("the token's repositories", () => {
    it("lists nothing without a token that works, and asks GitHub nothing", async () => {
        const { repos, calls } = setup({ state: "refused", login: "mira", busy: null, error: null });
        await repos.reload();
        expect([repos.list(), calls]).toEqual([null, []]);
    });

    it("reads a list again only when its screen comes back after a minute, or on Try again", async () => {
        const { repos, calls, later } = setup();
        await repos.refresh();
        later(59_000);
        await repos.refresh();
        expect(calls).toEqual(["repos null"]);
        later(1_000);
        await repos.refresh();
        await repos.reload();
        expect(calls).toEqual(["repos null", "repos null", "repos null"]);

        await repos.enter("acme", "billing");
        later(30_000);
        await repos.enter("ACME", "Billing");
        expect(calls.filter((c) => c.startsWith("prs"))).toHaveLength(1);
        later(30_000);
        await repos.enter("acme", "billing");
        await repos.retry("repo");
        expect(calls.filter((c) => c.startsWith("prs"))).toHaveLength(3);
    });

    it("keeps the rows shown when Show more fails, and gives GitHub's failure so the panel can say why", async () => {
        const { repos, fail } = setup();
        await repos.refresh();
        await repos.enter("acme", "billing");
        const open = () => billingPrs(repos).open;
        expect([open().rows.length, open().more]).toEqual([50, "idle"]);
        fail(true);
        expect(await repos.more("open")).toEqual(err(DOWN));
        expect([open().rows.length, open().more]).toEqual([50, "idle"]);
        fail(false);
        await repos.more("open");
        expect([open().rows.length, open().more, open().rows.at(-1)?.number]).toEqual([60, null, 441]);
    });

    it("keeps a list's rows on screen while it is read again, then shows the answer; a failed read keeps them and gives GitHub's failure, so the panel can say why", async () => {
        const { repos, repo, later, hold, release, fail, calls } = setup();
        await repos.refresh();
        later(60_000);
        repo.push({ owner: "acme", name: "docs", private: false, open: 1 });
        hold();
        const reading = repos.refresh();
        expect(repos.list()).toMatchObject({ status: "ready", total: 2 });
        release();
        await reading;
        expect(repos.list()).toMatchObject({ status: "ready", total: 3 });

        later(60_000);
        fail(true);
        expect(await repos.refresh()).toEqual(err(DOWN));
        expect(repos.list()).toMatchObject({ status: "ready", total: 3, notice: null });
        // Still not read since, so its screen coming back reads it again.
        fail(false);
        await repos.refresh();
        expect(calls.filter((c) => c.startsWith("repos"))).toHaveLength(4);
    });

    it("keeps a repository's PRs on screen while they are read again, and when that fails", async () => {
        const { repos, open, later, hold, release, fail } = setup();
        await repos.refresh();
        await repos.enter("acme", "billing");
        const total = () => billingPrs(repos).open.total;
        later(60_000);
        open.unshift(pr(501, 0));
        hold();
        const reading = repos.enter("acme", "billing");
        expect(repos.page("acme", "billing").prs.status).toBe("ready");
        release();
        await reading;
        expect(billingPrs(repos).open.rows[0].number).toBe(501);
        fail(true);
        expect(await repos.retry("repo")).toEqual(err(DOWN));
        expect(total()).toBe(61);
    });

    it("tries again exactly what failed: a Show more reads its page again, a read again the list again, each keeping the rows; with nothing failed, the list from its first page", async () => {
        const { repos, calls, later, fail } = setup();
        await repos.refresh();
        await repos.enter("acme", "billing");
        const open = () => billingPrs(repos).open.rows.length;
        fail(true);
        expect(await repos.more("open")).toEqual(err(DOWN));
        fail(false);
        await repos.retry("repo");
        expect([calls.at(-1), open()]).toEqual(['prs acme/billing {"open":"50"}', 60]);
        await repos.retry("repo");
        expect(calls.at(-1)).toBe('prs acme/billing {"open":null,"closed":null}');

        later(60_000);
        fail(true);
        expect(await repos.refresh()).toEqual(err(DOWN));
        fail(false);
        await repos.retry("repos");
        expect([calls.at(-1), repos.list()]).toMatchObject(["repos null", { status: "ready", total: 2 }]);
    });

    it("drops the rows and shows loading when the token changes: another token may see other repositories", async () => {
        const { repos, hold, release } = setup();
        await repos.refresh();
        await repos.enter("acme", "billing");
        repos.clear();
        hold();
        const reading = repos.reload();
        expect([repos.list(), repos.page("acme", "billing").prs]).toEqual([{ status: "loading" }, { status: "loading" }]);
        release();
        await reading;
        expect(repos.list()).toMatchObject({ status: "ready", total: 2 });
    });
});


type Answer = Paged<RepoSummary> | RepoPrs;

const isRepoPage = (value: Answer): value is Paged<RepoSummary> => "rows" in value;
const isRepoPrs = (value: Answer): value is RepoPrs => !("rows" in value);

/** GitHub answering each call only when the test says, in any order: `calls[i].answer(...)`, with an answer of the call's kind. */
const answeredByHand = () => {
    const calls: { what: string; answer: (value: Answer) => void; fail: () => void }[] = [];
    const ask = <T extends Answer>(what: string, fits: (value: Answer) => value is T) =>
        new Promise<Result<T, GithubFailure>>((resolve) =>
            calls.push({
                what,
                answer: (value) => {
                    invariant(fits(value), `${what} answered with the other kind of answer`);
                    resolve(ok(value));
                },
                fail: () => resolve(err(DOWN)),
            })
        );
    const github: Pick<Github, "repos" | "repoPrs"> = {
        repos: (cursor) => ask(`repos ${cursor}`, isRepoPage),
        repoPrs: (_owner, _name, want) => ask(`prs ${JSON.stringify(want)}`, isRepoPrs),
    };
    const clock = { now: T0 };
    const repos = createRepos({ github, access: () => SAVED, changed: () => undefined, now: () => clock.now });
    /** Lets every call made so far reach GitHub. */
    const asked = () => new Promise((resolve) => setTimeout(resolve, 0));
    return { calls, repos, asked, later: (ms: number) => (clock.now += ms) };
};

const repoPage = (names: string[], cursor: string | null, total: number): Paged<RepoSummary> => ({ rows: names.map((name) => ({ owner: "acme", name, private: true, open: 1 })), total, cursor });
const prOf = (number: number, state: PrState, hours: number): PrSummary => {
    const at = new Date(T0 - hours * 3_600_000).toISOString();
    return { number, title: `Change ${number}`, author: "mira", state, createdAt: at, updatedAt: at, closedAt: state === "open" ? null : at };
};
const groupOf = (rows: PrSummary[], cursor: string | null, total = rows.length): Paged<PrSummary> => ({ rows, total, cursor });

describe("the closed PRs read on their own", () => {
    it("stop at a failed page, and don't ask for it again", async () => {
        const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        const { calls, repos, asked } = answeredByHand();
        const entering = repos.enter("acme", "billing");
        calls[0].answer({ private: true, open: groupOf([prOf(10, "open", 1)], null), closed: groupOf([prOf(9, "merged", 2)], "c2", 40) });
        await asked();
        calls[1].fail();
        await asked();
        expect(calls.map((c) => c.what)).toEqual(['prs {"open":null,"closed":null}', 'prs {"closed":"c2"}']);
        await entering;
        expect(warn).toHaveBeenCalledTimes(1);
        warn.mockRestore();
    });
});

describe("Show more while its list is read again", () => {
    it.each(["the read again", "Show more"])("keeps the new first page when %s answers first: a repository pushed meanwhile stays", async (first) => {
        const { calls, repos, asked, later } = answeredByHand();
        const reading = repos.refresh();
        calls[0].answer(repoPage(["a", "b"], "2", 4));
        await reading;
        later(60_000);
        const again = repos.refresh();
        const next = repos.more("repos");
        await asked();
        expect(calls.map((c) => c.what)).toEqual(["repos null", "repos null", "repos 2"]);
        const [reread, page] = [() => calls[1].answer(repoPage(["NEW", "a"], "2", 5)), () => calls[2].answer(repoPage(["b", "c"], "4", 5))];
        const order = first === "Show more" ? [page, reread] : [reread, page];
        for (const answer of order) {
            answer();
            await asked();
        }
        await Promise.all([again, next]);
        expect(repos.list()).toMatchObject({ status: "ready", rows: [{ name: "NEW" }, { name: "a" }], total: 5, more: "idle" });
    });

    it("keeps a repository's new first pages: a PR merged meanwhile shows once, in its new group", async () => {
        const { calls, repos, asked, later } = answeredByHand();
        const entering = repos.enter("acme", "billing");
        calls[0].answer({ private: true, open: groupOf([prOf(10, "open", 1), prOf(9, "open", 2)], "2", 3), closed: groupOf([], null) });
        await entering;
        later(60_000);
        const again = repos.enter("acme", "billing");
        const next = repos.more("open");
        await asked();
        calls[1].answer({ private: true, open: groupOf([prOf(9, "open", 2), prOf(8, "open", 3)], null), closed: groupOf([prOf(10, "merged", 0)], null) });
        await again;
        calls[2].answer({ private: true, open: groupOf([prOf(8, "open", 3)], null, 3) });
        await next;
        const prs = billingPrs(repos);
        expect([prs.open.rows.map((r) => r.number), prs.closed.rows.map((r) => `${r.number} ${r.state}`)]).toEqual([[9, 8], ["10 merged"]]);
    });
});
