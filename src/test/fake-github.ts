/** GitHub's `/user` and `/user/repos`, and its GraphQL API, over made-up repositories: the token's repositories, their open counts and each one's PRs, a page at a time. */

import * as z from "../vendor/zod.ts";

/** A PR as GitHub's GraphQL API lists it. */
export type FakePr = { number: number; title: string; author: string; state: "OPEN" | "CLOSED" | "MERGED"; draft?: boolean; createdAt: string; updatedAt: string; closedAt: string | null };

export type FakeRepo = { owner: string; name: string; private: boolean; prs: FakePr[] };

const GRAPHQL = "https://api.github.com/graphql";
const USER = "https://api.github.com/user";
const USER_REPOS = "https://api.github.com/user/repos?";
const request = z.object({ query: z.string(), variables: z.record(z.string(), z.unknown()) });
const prsAsked = z.record(z.string(), z.nullable(z.string()));
const countsAsked = z.object({ ids: z.array(z.string()) });

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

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
 * Each answer is made when its request comes; `hold` keeps the lists' answers back, not the counts', until `release`
 * lets the newest, or all, go. `asked` lists each list's request: a page of repositories by its number, a repository's
 * PRs by their variables.
 */
export const fakeGithubApi = (options: { token: string; login: string; repos: FakeRepo[]; readsPrs?: boolean }) => {
    const { token, login, repos } = options;
    const asked: Record<string, string | null>[] = [];
    /** Whether the token reads PRs, and the answers held back, oldest first (null when none is). */
    const state: { readsPrs: boolean; held: (() => void)[] | null } = { readsPrs: options.readsPrs ?? true, held: null };

    const repositories = (url: URL) => {
        const per = Number(url.searchParams.get("per_page"));
        const page = Number(url.searchParams.get("page") ?? "1");
        const last = Math.max(1, Math.ceil(repos.length / per));
        const link = (n: number, rel: string) => `<${USER_REPOS}per_page=${per}&page=${n}>; rel="${rel}"`;
        const rows = repos.slice((page - 1) * per, page * per).map((r) => ({ node_id: `${r.owner}/${r.name}`, name: r.name, owner: { login: r.owner }, private: r.private }));
        return json(rows, 200, page < last ? { link: `${link(page + 1, "next")}, ${link(last, "last")}` } : {});
    };

    const counts = (ids: string[]) => {
        const open = (id: string) => repos.find((r) => `${r.owner}/${r.name}` === id)?.prs.filter((p) => p.state === "OPEN").length;
        const nodes = ids.map((id) => (state.readsPrs ? { id, pullRequests: { totalCount: open(id) } } : null));
        return json({ data: { nodes }, ...(state.readsPrs ? {} : { errors: [{ type: "FORBIDDEN" }] }) });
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

    const held = async (res: Response): Promise<Response> => {
        const waiting = state.held;
        if (waiting) await new Promise<void>((resolve) => waiting.push(resolve));
        return res;
    };

    /** The answer to a request for `/user`, `/user/repos` or GitHub's GraphQL API, else null. */
    const answer = async (url: string, init?: { headers?: Record<string, string>; body?: string }): Promise<Response | null> => {
        const listing = url.startsWith(USER_REPOS);
        if (url !== GRAPHQL && url !== USER && !listing) return null;
        if (init?.headers?.Authorization !== `Bearer ${token}`) return json({ message: "Bad credentials" }, 401);
        if (url === USER) return json({ login });
        if (listing) {
            const asks = new URL(url);
            asked.push({ page: asks.searchParams.get("page") });
            return held(repositories(asks));
        }
        const { query, variables } = request.parse(JSON.parse(init.body ?? "{}"));
        if (query.includes("nodes(ids")) return counts(countsAsked.parse(variables).ids);
        const prs = prsAsked.parse(variables);
        asked.push(prs);
        return held(prsOf(prs));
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
