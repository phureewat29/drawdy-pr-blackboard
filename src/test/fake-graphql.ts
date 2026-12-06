/** GitHub's GraphQL API, and `/user`, over made-up repositories: the token's repositories and each one's PRs, a page at a time. */

import * as z from "../vendor/zod.ts";

/** A PR as GitHub's GraphQL API lists it. */
export type FakePr = { number: number; title: string; author: string; state: "OPEN" | "CLOSED" | "MERGED"; draft?: boolean; createdAt: string; updatedAt: string; closedAt: string | null };

export type FakeRepo = { owner: string; name: string; private: boolean; prs: FakePr[] };

const GRAPHQL = "https://api.github.com/graphql";
const USER = "https://api.github.com/user";
const request = z.object({ query: z.string(), variables: z.record(z.string(), z.nullable(z.string())) });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A page of `rows` from `cursor`, an offset, with GitHub's page info. */
const pageOf = <Row>(rows: readonly Row[], cursor: string | null, size: number) => {
    const from = cursor === null ? 0 : Number(cursor);
    const end = from + size;
    return { totalCount: rows.length, pageInfo: { hasNextPage: end < rows.length, endCursor: String(end) }, nodes: rows.slice(from, end) };
};

const newest = (key: "createdAt" | "updatedAt") => (a: FakePr, b: FakePr) => b[key].localeCompare(a[key]) || b.number - a.number;

/**
 * `repos` in the order of their last push, a list a test may change; the token `token` belongs to `login`. Without the
 * Pull requests permission (`readsPrs: false`) the open counts come back null and a repository's PRs are forbidden.
 * Each answer is made when its request comes; `hold` keeps answers back until `release` lets the newest, or all, go.
 * `asked` lists each GraphQL request's variables.
 */
export const fakeGraphql = (options: { token: string; login: string; repos: FakeRepo[]; readsPrs?: boolean }) => {
    const { token, login, repos } = options;
    const asked: Record<string, string | null>[] = [];
    /** Whether the token reads PRs, and the answers held back, oldest first (null when none is). */
    const state: { readsPrs: boolean; held: (() => void)[] | null } = { readsPrs: options.readsPrs ?? true, held: null };

    const repositories = (cursor: string | null) => {
        const page = pageOf(repos, cursor, 100);
        const nodes = page.nodes.map((r) => ({ id: `${r.owner}/${r.name}`, name: r.name, owner: { login: r.owner }, isPrivate: r.private }));
        const counts = page.nodes.map((r) => (state.readsPrs ? { id: `${r.owner}/${r.name}`, pullRequests: { totalCount: r.prs.filter((p) => p.state === "OPEN").length } } : null));
        return json({ data: { viewer: { repos: { ...page, nodes }, counts: { nodes: counts } } }, ...(state.readsPrs ? {} : { errors: [{ type: "FORBIDDEN" }] }) });
    };

    const prsOf = (variables: Record<string, string | null>) => {
        const repo = repos.find((r) => r.owner === variables.owner && r.name === variables.name);
        if (!repo) return json({ data: { repository: null }, errors: [{ type: "NOT_FOUND" }] });
        if (!state.readsPrs) return json({ data: { repository: null }, errors: [{ type: "FORBIDDEN" }] });
        const open = repo.prs.filter((p) => p.state === "OPEN").sort(newest("createdAt"));
        const closed = repo.prs.filter((p) => p.state !== "OPEN").sort(newest("updatedAt"));
        const node = (p: FakePr) => ({ number: p.number, title: p.title, author: { login: p.author }, isDraft: p.draft ?? false, state: p.state, createdAt: p.createdAt, updatedAt: p.updatedAt, closedAt: p.closedAt });
        const group = (rows: FakePr[], cursor: string | null) => {
            const page = pageOf(rows, cursor, 50);
            return { ...page, nodes: page.nodes.map(node) };
        };
        return json({
            data: {
                repository: {
                    isPrivate: repo.private,
                    ...("open" in variables ? { open: group(open, variables.open) } : {}),
                    ...("closed" in variables ? { closed: group(closed, variables.closed) } : {}),
                },
            },
        });
    };

    /** The answer to a request for GitHub's GraphQL API or `/user`, else null. */
    const answer = async (url: string, init?: { headers?: Record<string, string>; body?: string }): Promise<Response | null> => {
        if (url !== GRAPHQL && url !== USER) return null;
        if (init?.headers?.Authorization !== `Bearer ${token}`) return json({ message: "Bad credentials" }, 401);
        if (url === USER) return json({ login });
        const { query, variables } = request.parse(JSON.parse(init.body ?? "{}"));
        asked.push(variables);
        const res = query.includes("viewer") ? repositories(variables.cursor ?? null) : prsOf(variables);
        const waiting = state.held;
        if (waiting) await new Promise<void>((resolve) => waiting.push(resolve));
        return res;
    };

    return {
        answer,
        asked,
        repos,
        hold: () => {
            state.held = [];
        },
        /** Lets the newest answer held go, or every one, oldest first, holding no more. */
        release: (which: "newest" | "all" = "all") => {
            if (which === "newest") return state.held?.pop()?.();
            const waiting = state.held ?? [];
            state.held = null;
            waiting.forEach((go) => go());
        },
        /** Gives the token the Pull requests permission, or takes it away. */
        readPrs: (yes: boolean) => (state.readsPrs = yes),
    };
};
