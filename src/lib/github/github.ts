/**
 * raw.githubusercontent.com serves file contents outside the API quota but refuses a token, so a private repository's
 * files come from the API's contents endpoint, one request each. A PR's `.diff` URL sends no CORS headers, so the diff
 * comes from the files endpoint.
 */

import { attempt, attemptAsync, limitAsync } from "../../vendor/es-toolkit.ts";
import { filesOf, GROUP_NAMES, graphqlErrors, prInfoOf, repoPrsOf, repoPrsQuery, REPOS_QUERY, reposOf, userOf, type Paged, type PrFile, type PrGroups, type PrInfo, type RepoPrs, type RepoSummary } from "./answers.ts";
import type { PrRef } from "./pr-ref.ts";
import { err, ok, type Result } from "../core/result.ts";

export type { FileStatus, Paged, PrFile, PrInfo, PrState, PrSummary, RepoSummary } from "./answers.ts";

// `refused`: GitHub turned the reader's token down.
type TokenUse = "none" | "sent" | "refused";

export type GithubFailure =
    | { kind: "not-found"; token: TokenUse }
    | { kind: "rate-limited"; resetAt: number | null; token: TokenUse }
    /** The token works, but not for this repository: it lacks a permission, or the organization's SSO hasn't approved it. */
    | { kind: "no-access"; sso: boolean }
    | { kind: "network" }
    | { kind: "http"; status: number }
    /** GitHub said yes in a shape the client can't read: a field renamed, a reason of no known type, or a proxy's JSON page. */
    | { kind: "unreadable" };

// After `refused`, `token` gives null until another is saved.
export type Auth = { token: () => Promise<string | null>; refused: (token: string) => void };

const NO_AUTH: Auth = { token: async () => null, refused: () => undefined };

export type Fetch = (url: string, init?: { method?: "GET" | "POST"; headers?: Record<string, string>; body?: string }) => Promise<Response>;

export const HOSTS = { api: "https://api.github.com/", raw: "https://raw.githubusercontent.com/" } as const;

export const GRAPHQL = `${HOSTS.api}graphql`;
const JSON_TYPE = "application/vnd.github+json";
// The contents endpoint's media type for the file's text, as raw.githubusercontent.com sends it.
const RAW_TYPE = "application/vnd.github.raw+json";
// GitHub's hourly API quota per IP without a token, and with one.
export const HOURLY = { none: 60, token: 5000 } as const;
// GitHub's files endpoint stops at 3000 files.
const MAX_FILES = 3000;
const PAGE = 100;
const PAGES_AT_ONCE = 4;

const pageCount = (changedFiles: number): number => Math.max(1, Math.ceil(Math.min(changedFiles, MAX_FILES) / PAGE));

export const prRequests = (changedFiles: number): number => 1 + pageCount(changedFiles);

// Null where the header is missing; `resetAt` in ms.
type RateLimit = { left: number | null; limit: number | null; resetAt: number | null };

// As GitHub's last answer told it; `resetAt` is 0 when unknown.
export type Quota = { left: number; limit: number; resetAt: number };

export const rateLimitOf = (res: Response): RateLimit => {
    const header = (name: string): number | null => {
        const value = res.headers.get(name);
        const n = value === null || value === "" ? Number.NaN : Number(value);
        return Number.isFinite(n) ? n : null;
    };
    const reset = header("x-ratelimit-reset");
    return { left: header("x-ratelimit-remaining"), limit: header("x-ratelimit-limit"), resetAt: reset !== null && reset > 0 ? reset * 1000 : null };
};

export type Answer<T> = Promise<Result<T, GithubFailure>>;

export type Github = {
    pr: (ref: PrRef) => Answer<PrInfo>;
    files: (ref: PrRef, count: number, onPage?: () => void) => Answer<PrFile[]>;
    /**
     * Null when the file can't be read. A private file (`isPrivate`) the token may not read, for want of Contents access
     * or of requests left, fails instead: every file after it would fail alike.
     */
    raw: (fullName: string, sha: string, path: string, isPrivate?: boolean) => Answer<string | null>;
    /** Most recently pushed first, 100 a page; one GraphQL request. */
    repos: (cursor: string | null) => Answer<Paged<RepoSummary>>;
    /** A page of each group in `want`, 50 a page; one GraphQL request. */
    repoPrs: (owner: string, name: string, want: PrGroups) => Answer<RepoPrs>;
};

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

// Also proves GitHub takes the token.
export const tokenOwner = async (fetch: Fetch, token: string): Promise<{ login: string } | "refused" | "unreachable"> => {
    const [, res] = await attemptAsync(() => fetch(`${HOSTS.api}user`, { headers: { Accept: JSON_TYPE, Authorization: `Bearer ${token}` } }));
    if (res?.status === 401) return "refused";
    if (!res?.ok) return "unreachable";
    const [, json] = await attemptAsync(() => res.json());
    return userOf(json) ?? "unreachable";
};

const outOfRequests = (res: Response): boolean => rateLimitOf(res).left === 0 || res.headers.has("retry-after");

const rateLimited = (res: Response): boolean => res.status === 429 || (res.status === 403 && outOfRequests(res));

const refusalOf = (res: Response, used: TokenUse): GithubFailure | null => {
    if (res.status === 404) return { kind: "not-found", token: used };
    if (rateLimited(res)) return { kind: "rate-limited", resetAt: rateLimitOf(res).resetAt, token: used };
    if (res.status === 403 && used === "sent") return { kind: "no-access", sso: res.headers.has("x-github-sso") };
    if (!res.ok) return { kind: "http", status: res.status };
    return null;
};

// GitHub answers GraphQL with 200 and the reason in `errors`, and says a spent quota in its headers too.
const graphqlFailure = (errors: readonly { type?: string }[], res: Response): GithubFailure => {
    const types = new Set(errors.map((e) => e.type));
    if (types.has("RATE_LIMITED") || outOfRequests(res)) return { kind: "rate-limited", resetAt: rateLimitOf(res).resetAt, token: "sent" };
    if (types.has("FORBIDDEN")) return { kind: "no-access", sso: res.headers.has("x-github-sso") };
    if (types.has("NOT_FOUND")) return { kind: "not-found", token: "sent" };
    return { kind: "unreadable" };
};

const textOf = async (res: Response): Promise<string | null> => (await attemptAsync(() => res.text()))[1];

// A body that isn't JSON comes from a captive portal or a proxy, not GitHub, so GitHub is out of reach.
const jsonOf = async (res: Response): Answer<unknown> => {
    const [error, json] = await attemptAsync((): Promise<unknown> => res.json());
    return error === null ? ok(json) : err({ kind: "network" });
};

const failsEveryFile = (failure: GithubFailure): boolean => failure.kind === "no-access" || failure.kind === "rate-limited";

export const createGithub = (fetch: Fetch, auth: Auth = NO_AUTH): Github => {
    /**
     * With `body`, a POST to GraphQL, which needs the token. A refused token is dropped: a GET goes again without it,
     * `tokenless` saying so; a POST fails as it would without one.
     */
    const request = async (url: string, accept: string, { body, tokenless = "none" }: { body?: string; tokenless?: Exclude<TokenUse, "sent"> } = {}): Answer<Response> => {
        const token = await auth.token();
        if (body !== undefined && !token) return err({ kind: "not-found", token: "none" });
        const headers = { Accept: accept, ...(token ? { Authorization: `Bearer ${token}` } : {}) };
        const init = body === undefined ? { headers } : { method: "POST" as const, headers: { ...headers, "Content-Type": "application/json" }, body };
        const [, res] = await attemptAsync(() => fetch(url, init));
        if (!res) return err({ kind: "network" });
        if (res.status === 401 && token) {
            auth.refused(token);
            return body === undefined ? request(url, accept, { tokenless: "refused" }) : err({ kind: "not-found", token: "refused" });
        }
        const refusal = refusalOf(res, token ? "sent" : tokenless);
        return refusal ? err(refusal) : ok(res);
    };

    const getJson = async (url: string): Answer<unknown> => {
        const res = await request(url, JSON_TYPE);
        return res.ok ? jsonOf(res.value) : res;
    };

    const graphql = async <T>(query: string, variables: Record<string, string | null>, read: (json: unknown) => T | null): Answer<T> => {
        const res = await request(GRAPHQL, JSON_TYPE, { body: JSON.stringify({ query, variables }) });
        if (!res.ok) return res;
        const json = await jsonOf(res.value);
        if (!json.ok) return json;
        const data = read(json.value);
        return data === null ? err(graphqlFailure(graphqlErrors(json.value), res.value)) : ok(data);
    };

    const pullUrl = (ref: PrRef) => `${HOSTS.api}repos/${ref.owner}/${ref.name}/pulls/${ref.number}`;

    const pr = async (ref: PrRef): Answer<PrInfo> => {
        const json = await getJson(pullUrl(ref));
        if (!json.ok) return json;
        const info = prInfoOf(json.value, ref);
        return info ? ok(info) : err({ kind: "unreadable" });
    };

    const page = async (ref: PrRef, n: number): Answer<PrFile[]> => {
        const json = await getJson(`${pullUrl(ref)}/files?per_page=${PAGE}&page=${n}`);
        return json.ok ? ok(filesOf(json.value)) : json;
    };

    const files = async (ref: PrRef, count: number, onPage = () => {}): Answer<PrFile[]> => {
        // Shared by the pages in flight: after the first failure no other page is asked for, as each would cost a request.
        const first: { failure: GithubFailure | null } = { failure: null };
        const pageOf = limitAsync(async (n: number): Answer<PrFile[]> => {
            if (first.failure) return err(first.failure);
            const got = await page(ref, n);
            if (got.ok) onPage();
            else first.failure ??= got.error;
            return got;
        }, PAGES_AT_ONCE);
        const pages = await Promise.all(Array.from({ length: pageCount(count) }, (_, i) => pageOf(i + 1)));
        return first.failure ? err(first.failure) : ok(pages.flatMap((p) => (p.ok ? p.value : [])));
    };

    const raw = async (fullName: string, sha: string, path: string, isPrivate = false): Answer<string | null> => {
        const [, encoded] = attempt(() => encodePath(path));
        if (encoded === null) return ok(null);
        if (!isPrivate) {
            const [, res] = await attemptAsync(() => fetch(`${HOSTS.raw}${fullName}/${sha}/${encoded}`));
            return ok(res?.ok ? await textOf(res) : null);
        }
        const res = await request(`${HOSTS.api}repos/${fullName}/contents/${encoded}?ref=${sha}`, RAW_TYPE);
        if (res.ok) return ok(await textOf(res.value));
        return failsEveryFile(res.error) ? res : ok(null);
    };

    const repos = (cursor: string | null): Answer<Paged<RepoSummary>> => graphql(REPOS_QUERY, { cursor }, reposOf);

    const repoPrs = (owner: string, name: string, want: PrGroups): Answer<RepoPrs> => {
        const asked = GROUP_NAMES.filter((g) => want[g] !== undefined);
        return graphql(repoPrsQuery(asked), { owner, name, ...Object.fromEntries(asked.map((g) => [g, want[g] ?? null])) }, (json) => repoPrsOf(json, asked));
    };

    return { pr, files, raw, repos, repoPrs };
};
