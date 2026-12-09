import { describe, expect, it } from "@jest/globals";
import { invariant } from "../../vendor/es-toolkit.ts";
import * as z from "../../vendor/zod.ts";
import { createGithub, tokenOwner, type Answer, type Fetch, type GithubFailure } from "./github.ts";

const valueOf = async <T>(answer: Answer<T>): Promise<T> => {
    const result = await answer;
    invariant(result.ok, "GitHub turned the request down");
    return result.value;
};

const failureOf = async (answer: Answer<unknown>): Promise<GithubFailure | null> => {
    const result = await answer;
    return result.ok ? null : result.error;
};

const withToken = (token: string | null) => {
    const store: { token: string | null } = { token };
    const refused: string[] = [];
    return {
        auth: { token: async () => store.token, refused: (t: string) => (refused.push(t), (store.token = null)) },
        refused,
    };
};

const pull = {
    number: 9,
    html_url: "https://github.com/a/b/pull/9",
    title: "Add a thing",
    body: null,
    state: "closed",
    draft: false,
    merged: true,
    user: { login: "ada" },
    base: { ref: "main", sha: "b", repo: { full_name: "a/b" } },
    head: { ref: "thing", sha: "h", repo: { full_name: "fork/b" } },
    additions: 2,
    deletions: 1,
    changed_files: 150,
};

describe("createGithub", () => {
    it("reads a PR, with its state and the repository its commits live in", async () => {
        const github = createGithub(async () => new Response(JSON.stringify(pull), { headers: { "x-ratelimit-remaining": "41" } }));
        const pr = await valueOf(github.pr({ owner: "a", name: "b", number: 9 }));
        expect(pr).toMatchObject({ state: "merged", author: "ada", headRepo: "fork/b", body: "", changedFiles: 150 });
    });

    it("pages through the files, 100 at a time", async () => {
        const urls: string[] = [];
        const github = createGithub(async (url) => {
            urls.push(url);
            const page = Number(new URL(url).searchParams.get("page"));
            const count = page === 1 ? 100 : 50;
            return new Response(JSON.stringify(Array.from({ length: count }, (_, i) => ({ filename: `f${page}-${i}.ts`, status: "modified", additions: 1, deletions: 0 }))));
        });
        const files = await valueOf(github.files({ owner: "a", name: "b", number: 9 }, 150));
        expect(files).toHaveLength(150);
        expect(urls).toHaveLength(2);
        expect(files[0]).not.toHaveProperty("patch");
    });

    it("keeps four pages in flight, the files in page order, and asks for no other page after a failure", async () => {
        const flight = { now: 0, most: 0 };
        const asked: number[] = [];
        const github = createGithub(async (url) => {
            const page = Number(new URL(url).searchParams.get("page"));
            asked.push(page);
            flight.now++;
            flight.most = Math.max(flight.most, flight.now);
            // Later pages answer first.
            await new Promise((resolve) => setTimeout(resolve, 30 - page));
            flight.now--;
            return new Response(JSON.stringify([{ filename: `f${page}.ts`, status: "modified", additions: 1, deletions: 0 }]));
        });
        const files = await valueOf(github.files({ owner: "a", name: "b", number: 9 }, 2188));
        expect(files.map((f) => f.path)).toEqual(Array.from({ length: 22 }, (_, i) => `f${i + 1}.ts`));
        expect(flight.most).toBe(4);
        asked.length = 0;
        const failing = createGithub(async (url) => {
            const page = Number(new URL(url).searchParams.get("page"));
            asked.push(page);
            await new Promise((resolve) => setTimeout(resolve, 5));
            return page === 3 ? new Response("{}", { status: 500 }) : new Response("[]");
        });
        expect(await failureOf(failing.files({ owner: "a", name: "b", number: 9 }, 2188))).toEqual({ kind: "http", status: 500 });
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(asked.length).toBeLessThan(8);
    });

    it("says when the hourly quota is spent, and when it comes back", async () => {
        const resetAt = Date.now() + 12 * 60_000;
        const github = createGithub(async () =>
            new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(resetAt / 1000)) } })
        );
        expect(await failureOf(github.pr({ owner: "a", name: "b", number: 9 }))).toEqual({ kind: "rate-limited", token: "none", resetAt: Math.floor(resetAt / 1000) * 1000 });
    });

    it("treats a missing PR as possibly private", async () => {
        const github = createGithub(async () => new Response("{}", { status: 404 }));
        expect(await failureOf(github.pr({ owner: "a", name: "b", number: 9 }))).toEqual({ kind: "not-found", token: "none" });
    });

    it("reports a network failure, and reads raw files without failing", async () => {
        const github = createGithub(async () => {
            throw new TypeError("Failed to fetch");
        });
        expect(await failureOf(github.pr({ owner: "a", name: "b", number: 9 }))).toEqual({ kind: "network" });
        expect(await valueOf(github.raw("a/b", "h", "src/x.ts"))).toBeNull();
    });

    it("fails as out of reach when a PR or a page of its files isn't JSON: a captive portal or a proxy answered, not GitHub", async () => {
        const github = createGithub(async () => new Response("<!doctype html><title>Sign in to the Wi-Fi</title>"));
        expect(await failureOf(github.pr({ owner: "a", name: "b", number: 9 }))).toEqual({ kind: "network" });
        expect(await failureOf(github.files({ owner: "a", name: "b", number: 9 }, 3))).toEqual({ kind: "network" });
    });

    it("fails as unreadable when a PR's JSON is of another shape: a proxy's JSON page, or a field GitHub renamed", async () => {
        const github = createGithub(async () => new Response(JSON.stringify({ message: "ok" })));
        expect(await failureOf(github.pr({ owner: "a", name: "b", number: 9 }))).toEqual({ kind: "unreadable" });
    });

    it("reads nothing for a path it can't put in a URL, and fails for a private file the token may not read", async () => {
        const github = createGithub(async () => new Response("{}", { status: 403 }), withToken("tok").auth);
        expect(await valueOf(github.raw("a/b", "h", "bad\uD800.ts"))).toBeNull();
        expect(await failureOf(github.raw("a/b", "h", "src/x.ts", true))).toEqual({ kind: "no-access", sso: false });
        expect(await valueOf(createGithub(async () => new Response("{}", { status: 404 }), withToken("tok").auth).raw("a/b", "h", "src/x.ts", true))).toBeNull();
    });

    it("encodes each part of a raw file's path", async () => {
        const urls: string[] = [];
        const github = createGithub(async (url) => {
            urls.push(url);
            return new Response("text");
        });
        await github.raw("a/b", "h", "docs/a file#1.md");
        expect(urls[0]).toBe("https://raw.githubusercontent.com/a/b/h/docs/a%20file%231.md");
    });

    it("knows a private repository's PR, by its base or its head, and reads its files from the base repo, which the reader's token covers", async () => {
        const privately = (base: boolean, head: boolean) =>
            createGithub(async () => new Response(JSON.stringify({ ...pull, base: { repo: { full_name: "a/b", private: base } }, head: { sha: "h", repo: { full_name: "fork/b", private: head } } })));
        const read = async (base: boolean, head: boolean) => {
            const { private: secret, headRepo } = await valueOf(privately(base, head).pr({ owner: "a", name: "b", number: 9 }));
            return [secret, headRepo];
        };
        // The author's private fork may lie outside the token; the base repo keeps the PR's commits under refs/pull/9/head.
        expect(await read(true, true)).toEqual([true, "a/b"]);
        expect(await read(false, true)).toEqual([true, "a/b"]);
        expect(await read(false, false)).toEqual([false, "fork/b"]);
    });
});

describe("createGithub with the reader's token", () => {
    type Asked = { url: string; auth?: string; accept?: string };
    const recorder = (answer: (asked: Asked) => Response) => {
        const asked: Asked[] = [];
        const fetch = async (url: string, init?: { headers?: Record<string, string> }) => {
            const a = { url, auth: init?.headers?.Authorization, accept: init?.headers?.Accept };
            asked.push(a);
            return answer(a);
        };
        return { fetch, asked };
    };
    it("sends the token to GitHub's API as a bearer token, and none without one", async () => {
        const net = recorder(() => new Response(JSON.stringify(pull)));
        await createGithub(net.fetch, withToken("tok").auth).pr({ owner: "a", name: "b", number: 9 });
        await createGithub(net.fetch).pr({ owner: "a", name: "b", number: 9 });
        expect(net.asked.map((a) => a.auth)).toEqual(["Bearer tok", undefined]);
    });

    it("reads a private repository's files from the contents endpoint with the token, and a public one's from the raw host without it", async () => {
        const net = recorder(() => new Response("text"));
        const github = createGithub(net.fetch, withToken("tok").auth);
        await github.raw("a/b", "h", "src/a file.ts", true);
        await github.raw("a/b", "h", "src/a file.ts");
        expect(net.asked).toEqual([
            { url: "https://api.github.com/repos/a/b/contents/src/a%20file.ts?ref=h", auth: "Bearer tok", accept: "application/vnd.github.raw+json" },
            { url: "https://raw.githubusercontent.com/a/b/h/src/a%20file.ts", auth: undefined, accept: undefined },
        ]);
    });

    it("drops a token GitHub refuses and asks again without it, so a public PR still opens", async () => {
        const net = recorder((a) => (a.auth ? new Response("{}", { status: 401 }) : new Response(JSON.stringify(pull))));
        const { auth, refused } = withToken("old");
        const pr = await valueOf(createGithub(net.fetch, auth).pr({ owner: "a", name: "b", number: 9 }));
        expect(pr.title).toBe("Add a thing");
        expect(refused).toEqual(["old"]);
        expect(net.asked.map((a) => a.auth)).toEqual(["Bearer old", undefined]);
    });

    it("says a private PR needs the token GitHub refused", async () => {
        const net = recorder((a) => new Response("{}", { status: a.auth ? 401 : 404 }));
        expect(await failureOf(createGithub(net.fetch, withToken("old").auth).pr({ owner: "a", name: "b", number: 9 }))).toEqual({ kind: "not-found", token: "refused" });
    });

    it("blames the token sent last, not one refused before it: a token saved meanwhile goes with the second ask", async () => {
        const net = recorder((a) => new Response("{}", { status: a.auth === "Bearer old" ? 401 : 404 }));
        const store = { token: "old" };
        const auth = { token: async () => store.token, refused: () => (store.token = "new") };
        const failure = await failureOf(createGithub(net.fetch, auth).pr({ owner: "a", name: "b", number: 9 }));
        expect(net.asked.map((a) => a.auth)).toEqual(["Bearer old", "Bearer new"]);
        expect(failure).toEqual({ kind: "not-found", token: "sent" });
    });

    it("tells a token that can't read a repository from one the organization's SSO hasn't approved", async () => {
        const sso = recorder(() => new Response("{}", { status: 403, headers: { "x-github-sso": "required; url=https://github.com/orgs/a/sso" } }));
        const scope = recorder(() => new Response("{}", { status: 403 }));
        const withTokenFrom = (net: ReturnType<typeof recorder>) => failureOf(createGithub(net.fetch, withToken("tok").auth).pr({ owner: "a", name: "b", number: 9 }));
        expect(await withTokenFrom(sso)).toEqual({ kind: "no-access", sso: true });
        expect(await withTokenFrom(scope)).toEqual({ kind: "no-access", sso: false });
        expect(await failureOf(createGithub(scope.fetch).pr({ owner: "a", name: "b", number: 9 }))).toEqual({ kind: "http", status: 403 });
    });

    it("finds whose a token is, which also proves GitHub takes it", async () => {
        const net = recorder((a) => (a.auth === "Bearer good" ? new Response(JSON.stringify({ login: "ada" })) : new Response("{}", { status: 401 })));
        expect(await tokenOwner(net.fetch, "good")).toEqual({ login: "ada" });
        expect(await tokenOwner(net.fetch, "bad")).toBe("refused");
        expect(await tokenOwner(async () => Promise.reject(new TypeError("offline")), "good")).toBe("unreachable");
        expect(net.asked[0].url).toBe("https://api.github.com/user");
    });
});

describe("a token's repositories and their PRs", () => {
    type Posted = { url: string; method?: string; auth?: string; query: string; variables: Record<string, unknown> };
    const postedBody = z.object({ query: z.string(), variables: z.record(z.string(), z.unknown()) });
    const graphqlNet = (answer: (posted: Posted) => Response | Promise<Response>) => {
        const posted: Posted[] = [];
        const fetch: Fetch = async (url, init) => {
            const { query, variables } = postedBody.parse(JSON.parse(init?.body ?? "{}"));
            const p = { url, method: init?.method, auth: init?.headers?.Authorization, query, variables };
            posted.push(p);
            return answer(p);
        };
        return { fetch, posted };
    };
    const json = (body: unknown, headers: Record<string, string> = {}, status = 200) => new Response(JSON.stringify(body), { status, headers });
    const squeeze = (query: string) => query.replace(/\s+/g, " ");

    // A repository: its name, its open PRs (null where the token can't read them), whether it is private, and whether GitHub disabled it.
    type Fake = [name: string, open: number | null, isPrivate?: boolean, disabled?: boolean];
    const LIST = "https://api.github.com/user/repos?sort=pushed&affiliation=owner,collaborator,organization_member";
    const idsShape = z.object({ ids: z.array(z.string()) });

    /** `/user/repos` over `all`, a page at a time with GitHub's Link header, and GraphQL's open counts by node id. */
    const reposNet = (all: Fake[], answers: { list?: () => Response | Promise<Response>; counts?: () => Response | Promise<Response> } = {}) => {
        const asked: { url: string; method?: string; auth?: string; ids?: string[] }[] = [];
        const list = (url: URL) => {
            const per = Number(url.searchParams.get("per_page"));
            const page = Number(url.searchParams.get("page") ?? "1");
            const last = Math.max(1, Math.ceil(all.length / per));
            const link = (n: number, rel: string) => `<https://api.github.com/user/repos?per_page=${per}&sort=pushed&page=${n}>; rel="${rel}"`;
            const links = [...(page > 1 ? [link(page - 1, "prev"), link(1, "first")] : []), ...(page < last ? [link(page + 1, "next"), link(last, "last")] : [])];
            const rows = all.slice((page - 1) * per, page * per).map(([name, , isPrivate = false, disabled = false]) => ({ node_id: `R_${name}`, name, owner: { login: "acme" }, private: isPrivate, disabled }));
            return json(rows, links.length > 0 ? { link: links.join(", ") } : {});
        };
        const counts = (ids: string[]) => {
            const open = new Map(all.map(([name, n]) => [`R_${name}`, n]));
            return json({
                data: { nodes: ids.map((id) => (open.get(id) == null ? null : { id, pullRequests: { totalCount: open.get(id) } })) },
                errors: ids.flatMap((id, i) => (open.get(id) == null ? [{ type: "FORBIDDEN", path: ["nodes", i, "pullRequests"], message: "Resource not accessible by personal access token" }] : [])),
            });
        };
        const fetch: Fetch = async (url, init) => {
            const auth = init?.headers?.Authorization;
            if (init?.body === undefined) {
                asked.push({ url, method: init?.method, auth });
                return answers.list ? answers.list() : list(new URL(url));
            }
            const { query, variables } = postedBody.parse(JSON.parse(init.body));
            const { ids } = idsShape.parse(variables);
            asked.push({ url, method: init.method, auth, ids });
            expect(squeeze(query)).toBe("query($ids: [ID!]!) { nodes(ids: $ids) { ... on Repository { id pullRequests(states: OPEN) { totalCount } } } }");
            return answers.counts ? answers.counts() : counts(ids);
        };
        return { fetch, asked };
    };

    it("lists the token's repositories most recently pushed first, 100 a page, from REST, each with its open PRs from GraphQL", async () => {
        const all: Fake[] = [["billing", 4, true], ["site", 0], ...Array.from({ length: 99 }, (_, i): Fake => [`repo-${i}`, 1])];
        const net = reposNet(all);
        const github = createGithub(net.fetch, withToken("tok").auth);
        const first = await valueOf(github.repos(null));
        expect(first.rows.slice(0, 2)).toEqual([
            { owner: "acme", name: "billing", private: true, open: 4 },
            { owner: "acme", name: "site", private: false, open: 0 },
        ]);
        expect([first.rows.length, first.total, first.cursor]).toEqual([100, 101, "2:0"]);
        // A page with one after it asks for the count: at one repository a page, the last page's number.
        expect(net.asked.map((a) => [a.url, a.method, a.auth, a.ids?.length])).toEqual(
            expect.arrayContaining([
                [`${LIST}&per_page=100&page=1`, undefined, "Bearer tok", undefined],
                [`${LIST}&per_page=1`, undefined, "Bearer tok", undefined],
                ["https://api.github.com/graphql", "POST", "Bearer tok", 100],
            ])
        );
        expect(net.asked).toHaveLength(3);
        // The last page counts itself.
        expect(await valueOf(github.repos("2:0"))).toEqual({ rows: [{ owner: "acme", name: "repo-98", private: false, open: 1 }], total: 101, cursor: null });
        expect(net.asked.slice(3).map((a) => [a.url, a.ids])).toEqual([
            [`${LIST}&per_page=100&page=2`, undefined],
            ["https://api.github.com/graphql", ["R_repo-98"]],
        ]);
    });

    it("keeps a repository whose PRs the token can't read, its open count null, without failing", async () => {
        const net = reposNet([["billing", null, true], ["site", 3]]);
        expect(await valueOf(createGithub(net.fetch, withToken("tok").auth).repos(null))).toEqual({
            rows: [
                { owner: "acme", name: "billing", private: true, open: null },
                { owner: "acme", name: "site", private: false, open: 3 },
            ],
            total: 2,
            cursor: null,
        });
    });

    it("leaves out a repository GitHub has disabled, which no one may read, and counts without it once the last page is in", async () => {
        const all: Fake[] = [["blocked", 0, false, true], ...Array.from({ length: 100 }, (_, i): Fake => [`repo-${i}`, 1]), ["gone", 0, false, true]];
        const net = reposNet(all);
        const github = createGithub(net.fetch, withToken("tok").auth);
        const first = await valueOf(github.repos(null));
        expect([first.rows.length, first.rows.some((r) => r.name === "blocked"), first.total, first.cursor]).toEqual([99, false, 101, "2:1"]);
        expect(net.asked.find((a) => a.ids)?.ids).not.toContain("R_blocked");
        const last = await valueOf(github.repos(first.cursor));
        expect([last.rows.map((r) => r.name), last.total, last.cursor]).toEqual([["repo-99"], 100, null]);
    });

    it("lists no repositories without asking GraphQL", async () => {
        const net = reposNet([]);
        expect(await valueOf(createGithub(net.fetch, withToken("tok").auth).repos(null))).toEqual({ rows: [], total: 0, cursor: null });
        expect(net.asked).toHaveLength(1);
    });

    it("asks nothing without a token, which the list and GraphQL need, and doesn't ask again without one GitHub refuses", async () => {
        const none = reposNet([["billing", 4]]);
        expect(await failureOf(createGithub(none.fetch).repos(null))).toEqual({ kind: "not-found", token: "none" });
        expect(none.asked).toEqual([]);
        const net = reposNet([], { list: () => json({ message: "Bad credentials" }, {}, 401) });
        const { auth, refused } = withToken("old");
        expect(await failureOf(createGithub(net.fetch, auth).repos(null))).toEqual({ kind: "not-found", token: "refused" });
        expect(refused).toEqual(["old"]);
        expect(net.asked).toHaveLength(1);
        const graph = graphqlNet(() => json({ message: "Bad credentials" }, {}, 401));
        const again = withToken("old");
        expect(await failureOf(createGithub(graph.fetch, again.auth).repoPrs("acme", "billing", { open: null }))).toEqual({ kind: "not-found", token: "refused" });
        expect(again.refused).toEqual(["old"]);
        expect(graph.posted).toHaveLength(1);
    });

    it.each([
        ["a list from SSO", { list: () => json({}, { "x-github-sso": "required; url=https://github.com/orgs/acme/sso" }, 403) }, { kind: "no-access", sso: true }],
        ["a list of another shape", { list: () => json({ message: "Moved" }) }, { kind: "unreadable" }],
        ["a list that isn't JSON", { list: () => new Response("<!doctype html><title>Sign in to the Wi-Fi</title>") }, { kind: "network" }],
        ["counts that are rate limited", { counts: () => json({ data: null, errors: [{ type: "RATE_LIMITED" }] }, { "x-ratelimit-reset": "1800000000" }) }, { kind: "rate-limited", resetAt: 1_800_000_000_000, token: "sent" }],
        ["counts out of reach", { counts: () => Promise.reject(new TypeError("offline")) }, { kind: "network" }],
        ["counts of another shape", { counts: () => json({ data: { viewer: null } }) }, { kind: "unreadable" }],
    ])("fails the list on %s", async (_, answers, failure) => {
        expect(await failureOf(createGithub(reposNet([["billing", 4]], answers).fetch, withToken("tok").auth).repos(null))).toEqual(failure);
    });

    it.each([
        ["a refused connection", () => Promise.reject(new TypeError("offline")), { kind: "network" }],
        ["a secondary rate limit, as a 403", () => json({}, { "retry-after": "60" }, 403), { kind: "rate-limited", resetAt: null, token: "sent" }],
        ["a 429", () => json({}, { "x-ratelimit-reset": "1800000000" }, 429), { kind: "rate-limited", resetAt: 1_800_000_000_000, token: "sent" }],
        ["a 403 for SSO", () => json({}, { "x-github-sso": "required; url=https://github.com/orgs/acme/sso" }, 403), { kind: "no-access", sso: true }],
        ["a 403", () => json({}, {}, 403), { kind: "no-access", sso: false }],
        ["a 502", () => json({}, {}, 502), { kind: "http", status: 502 }],
        ["RATE_LIMITED", () => json({ data: null, errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] }, { "x-ratelimit-reset": "1800000000" }), { kind: "rate-limited", resetAt: 1_800_000_000_000, token: "sent" }],
        ["no requests left, as the headers say", () => json({ errors: [{ message: "API rate limit exceeded" }] }, { "x-ratelimit-remaining": "0" }), { kind: "rate-limited", resetAt: null, token: "sent" }],
        ["FORBIDDEN under SSO", () => json({ data: null, errors: [{ type: "FORBIDDEN", message: "Resource protected by organization SAML enforcement" }] }, { "x-github-sso": "required; url=x" }), { kind: "no-access", sso: true }],
        ["FORBIDDEN", () => json({ data: null, errors: [{ type: "FORBIDDEN", message: "Resource not accessible by personal access token" }] }), { kind: "no-access", sso: false }],
        ["NOT_FOUND", () => json({ data: null, errors: [{ type: "NOT_FOUND", message: "Could not resolve" }] }), { kind: "not-found", token: "sent" }],
        ["an error of no known type", () => json({ data: null, errors: [{ type: "SOMETHING_NEW" }] }), { kind: "unreadable" }],
        ["data of another shape", () => json({ data: { repository: { isPrivate: "yes" } } }), { kind: "unreadable" }],
        ["a captive portal's page, which isn't JSON", () => new Response("<!doctype html><title>Sign in to the Wi-Fi</title>"), { kind: "network" }],
    ])("fails a GraphQL read on %s with the failure REST gives for it", async (_, answer, failure) => {
        expect(await failureOf(createGithub(graphqlNet(answer).fetch, withToken("tok").auth).repoPrs("acme", "billing", { open: null }))).toEqual(failure);
    });

    const pull = (number: number, state: "OPEN" | "CLOSED" | "MERGED", extra: Record<string, unknown> = {}) => ({
        number,
        title: `PR ${number}`,
        author: { login: "mira" },
        isDraft: false,
        state,
        createdAt: "2026-12-01T10:00:00Z",
        updatedAt: "2026-12-03T10:00:00Z",
        closedAt: state === "OPEN" ? null : "2026-12-02T10:00:00Z",
        ...extra,
    });
    const group = (nodes: unknown[], total: number, next: string | null) => ({ totalCount: total, pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes });

    it("reads a repository's open and closed PRs in one request: open by opening, closed and merged by update, 50 a group", async () => {
        const net = graphqlNet(() =>
            json({
                data: {
                    repository: {
                        isPrivate: true,
                        open: group([pull(9, "OPEN"), pull(8, "OPEN", { isDraft: true })], 4, "o1"),
                        closed: group([pull(7, "MERGED"), pull(6, "CLOSED", { author: null })], 2, null),
                    },
                },
            })
        );
        const prs = await valueOf(createGithub(net.fetch, withToken("tok").auth).repoPrs("acme", "billing", { open: null, closed: null }));
        expect(prs).toEqual({
            private: true,
            open: {
                rows: [
                    { number: 9, title: "PR 9", author: "mira", state: "open", createdAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-03T10:00:00Z", closedAt: null },
                    { number: 8, title: "PR 8", author: "mira", state: "draft", createdAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-03T10:00:00Z", closedAt: null },
                ],
                total: 4,
                cursor: "o1",
            },
            closed: {
                rows: [
                    { number: 7, title: "PR 7", author: "mira", state: "merged", createdAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-03T10:00:00Z", closedAt: "2026-12-02T10:00:00Z" },
                    { number: 6, title: "PR 6", author: "ghost", state: "closed", createdAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-03T10:00:00Z", closedAt: "2026-12-02T10:00:00Z" },
                ],
                total: 2,
                cursor: null,
            },
        });
        const [asked] = net.posted;
        expect(asked.variables).toEqual({ owner: "acme", name: "billing", open: null, closed: null });
        const query = squeeze(asked.query);
        expect(query).toContain("repository(owner: $owner, name: $name)");
        expect(query).toContain("open: pullRequests(states: OPEN, first: 50, after: $open, orderBy: {field: CREATED_AT, direction: DESC})");
        expect(query).toContain("closed: pullRequests(states: [CLOSED, MERGED], first: 50, after: $closed, orderBy: {field: UPDATED_AT, direction: DESC})");
    });

    it("asks only for the group whose next page is wanted, from its cursor", async () => {
        const net = graphqlNet(() => json({ data: { repository: { isPrivate: false, closed: group([pull(3, "CLOSED")], 60, "c3") } } }));
        const prs = await valueOf(createGithub(net.fetch, withToken("tok").auth).repoPrs("acme", "site", { closed: "c2" }));
        expect(prs).toEqual({ private: false, closed: { rows: [expect.objectContaining({ number: 3, state: "closed" })], total: 60, cursor: "c3" } });
        expect(net.posted[0].variables).toEqual({ owner: "acme", name: "site", closed: "c2" });
        expect(net.posted[0].query).not.toMatch(/\bopen\b|\$open/);
    });

    it("fails as not found for a repository the token can't see, and as no access for one whose PRs it can't read", async () => {
        const missing = graphqlNet(() => json({ data: { repository: null }, errors: [{ type: "NOT_FOUND", path: ["repository"], message: "Could not resolve to a Repository with the name 'acme/nope'." }] }));
        expect(await failureOf(createGithub(missing.fetch, withToken("tok").auth).repoPrs("acme", "nope", { open: null, closed: null }))).toEqual({ kind: "not-found", token: "sent" });
        // The groups can't be null, so a refused one takes the repository with it.
        const denied = graphqlNet(() => json({ data: { repository: null }, errors: [{ type: "FORBIDDEN", path: ["repository", "open"], message: "Resource not accessible by personal access token" }] }));
        expect(await failureOf(createGithub(denied.fetch, withToken("tok").auth).repoPrs("acme", "billing", { open: null, closed: null }))).toEqual({ kind: "no-access", sso: false });
    });
});
