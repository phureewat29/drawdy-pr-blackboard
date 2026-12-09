/** Each answer is checked against the shape GitHub documents; anything that doesn't fit reads as missing. */

import * as z from "../../vendor/zod.ts";
import type { PrRef } from "./pr-ref.ts";

export type PrState = "open" | "draft" | "merged" | "closed";

export type PrInfo = {
    ref: PrRef;
    url: string;
    title: string;
    body: string;
    author: string;
    state: PrState;
    headSha: string;
    /**
     * The head repository, or for a private PR the base one: it keeps the PR's commits under refs/pull/N/head, and the
     * reader's token covers it where a private fork may not be.
     */
    headRepo: string;
    private: boolean;
    additions: number;
    deletions: number;
    changedFiles: number;
};

export type FileStatus = z.Infer<typeof fileStatusShape>;

export type PrFile = {
    path: string;
    previousPath?: string;
    status: FileStatus;
    additions: number;
    deletions: number;
    /** Missing when GitHub leaves out a file's diff, such as a very large or binary one. */
    patch?: string;
};

// `cursor` is null after the last page.
export type Paged<Row> = { rows: Row[]; total: number; cursor: string | null };

// `open` is null when the token can't read the repository's PRs.
export type RepoSummary = { owner: string; name: string; private: boolean; open: number | null };

// A repository as `/user/repos` lists it, with the node id its open count is asked by.
export type UserRepo = Omit<RepoSummary, "open"> & { id: string };

export type PrSummary = { number: number; title: string; author: string; state: PrState; createdAt: string; updatedAt: string; closedAt: string | null };

export const GROUP_NAMES = ["open", "closed"] as const;
type GroupName = (typeof GROUP_NAMES)[number];

// Each group from its cursor, null for its first page; a group left out isn't read.
export type PrGroups = Partial<Record<GroupName, string | null>>;

export type RepoPrs = { private: boolean } & Partial<Record<GroupName, Paged<PrSummary>>>;

const userShape = z.object({ login: z.string() });
const repoShape = z.nullable(z.object({ full_name: z.string(), private: z.optional(z.boolean()) }));
const stateShape = z.enum(["open", "closed"]);
const pullShape = z.object({
    number: z.number(),
    html_url: z.string(),
    title: z.string(),
    body: z.nullable(z.string()),
    state: stateShape,
    draft: z.optional(z.boolean()),
    merged: z.optional(z.boolean()),
    merged_at: z.optional(z.nullable(z.string())),
    user: z.nullable(userShape),
    base: z.object({ repo: repoShape }),
    head: z.object({ sha: z.string(), repo: repoShape }),
    additions: z.number(),
    deletions: z.number(),
    changed_files: z.number(),
});
const fileStatusShape = z.enum(["added", "removed", "modified", "renamed", "copied", "changed", "unchanged"]);
const fileShape = z.object({
    filename: z.string(),
    previous_filename: z.optional(z.string()),
    status: fileStatusShape,
    additions: z.number(),
    deletions: z.number(),
    patch: z.optional(z.string()),
});

const pageInfoShape = z.object({ hasNextPage: z.boolean(), endCursor: z.nullable(z.string()) });
const errorsShape = z.object({ errors: z.optional(z.array(z.object({ type: z.optional(z.string()) }))) });
// GitHub's `data` is null, or partial, when an error took some of it.
const dataShape = <S extends Parameters<typeof z.nullable>[0]>(shape: S) => z.object({ data: z.optional(z.nullable(shape)) });

const repoRowShape = z.object({ node_id: z.string(), name: z.string(), owner: z.object({ login: z.string() }), private: z.boolean(), disabled: z.optional(z.boolean()) });
const openCountShape = z.object({ id: z.string(), pullRequests: z.object({ totalCount: z.number() }) });
const openCountsShape = dataShape(z.object({ nodes: z.array(z.unknown()) }));
const prNodeShape = z.object({
    number: z.number(),
    title: z.string(),
    author: z.nullable(z.object({ login: z.string() })),
    isDraft: z.boolean(),
    state: z.enum(["OPEN", "CLOSED", "MERGED"]),
    createdAt: z.string(),
    updatedAt: z.string(),
    closedAt: z.nullable(z.string()),
});
const prGroupShape = z.object({ totalCount: z.number(), pageInfo: pageInfoShape, nodes: z.array(z.nullable(prNodeShape)) });
const repoPrsShape = dataShape(z.object({ repository: z.nullable(z.object({ isPrivate: z.boolean(), open: z.optional(prGroupShape), closed: z.optional(prGroupShape) })) }));

// Each repository's open PRs, by GitHub's node id; a count the token may not read nulls that node alone.
export const OPEN_COUNTS_QUERY = "query($ids: [ID!]!) { nodes(ids: $ids) { ... on Repository { id pullRequests(states: OPEN) { totalCount } } } }";

// Open PRs by opening, as GitHub lists them; closed and merged by update, as `closedOrder` needs.
const PR_GROUPS: Record<GroupName, string> = {
    open: "pullRequests(states: OPEN, first: 50, after: $open, orderBy: {field: CREATED_AT, direction: DESC})",
    closed: "pullRequests(states: [CLOSED, MERGED], first: 50, after: $closed, orderBy: {field: UPDATED_AT, direction: DESC})",
};
const PR_FIELDS = "totalCount pageInfo { hasNextPage endCursor } nodes { number title author { login } isDraft state createdAt updatedAt closedAt }";

export const repoPrsQuery = (asked: readonly GroupName[]): string => `query($owner: String!, $name: String!${asked.map((g) => `, $${g}: String`).join("")}) {
            repository(owner: $owner, name: $name) { isPrivate ${asked.map((g) => `${g}: ${PR_GROUPS[g]} { ${PR_FIELDS} }`).join(" ")} }
        }`;

// A merged PR is closed too, so merged goes first; draft counts only while open.
const stateOf = ({ merged, state, draft = false }: { merged: boolean; state: z.Infer<typeof stateShape>; draft?: boolean }): PrState => {
    if (merged) return "merged";
    if (state === "closed") return "closed";
    return draft ? "draft" : "open";
};

const pagedOf = <Node, Row>(list: { totalCount: number; pageInfo: z.Infer<typeof pageInfoShape>; nodes: (Node | null)[] }, row: (node: Node) => Row): Paged<Row> => ({
    rows: list.nodes.flatMap((node) => (node ? [row(node)] : [])),
    total: list.totalCount,
    cursor: list.pageInfo.hasNextPage ? list.pageInfo.endCursor : null,
});

const prSummaryOf = (n: z.Infer<typeof prNodeShape>): PrSummary => ({
    number: n.number,
    title: n.title,
    author: n.author?.login ?? "ghost",
    state: stateOf({ merged: n.state === "MERGED", state: n.state === "OPEN" ? "open" : "closed", draft: n.isDraft }),
    createdAt: n.createdAt,
    updatedAt: n.updatedAt,
    closedAt: n.closedAt,
});

const fileOf = (f: z.Infer<typeof fileShape>): PrFile => ({
    path: f.filename,
    ...(f.previous_filename ? { previousPath: f.previous_filename } : {}),
    status: f.status,
    additions: f.additions,
    deletions: f.deletions,
    ...(f.patch !== undefined ? { patch: f.patch } : {}),
});

export const userOf = (json: unknown): { login: string } | null => {
    const user = userShape.safeParse(json).data;
    return user ? { login: user.login } : null;
};

export const prInfoOf = (json: unknown, ref: PrRef): PrInfo | null => {
    const p = pullShape.safeParse(json).data;
    if (!p) return null;
    const base = p.base.repo?.full_name ?? `${ref.owner}/${ref.name}`;
    const isPrivate = p.base.repo?.private === true || p.head.repo?.private === true;
    return {
        ref,
        url: p.html_url,
        title: p.title,
        body: p.body ?? "",
        author: p.user?.login ?? "ghost",
        state: stateOf({ merged: Boolean(p.merged || p.merged_at), state: p.state, draft: p.draft }),
        headSha: p.head.sha,
        headRepo: isPrivate ? base : (p.head.repo?.full_name ?? base),
        private: isPrivate,
        additions: p.additions,
        deletions: p.deletions,
        changedFiles: p.changed_files,
    };
};

export const filesOf = (json: unknown): PrFile[] =>
    (Array.isArray(json) ? json : []).flatMap((item) => {
        const f = fileShape.safeParse(item).data;
        return f ? [fileOf(f)] : [];
    });

export const graphqlErrors = (json: unknown): { type?: string }[] => errorsShape.safeParse(json).data?.errors ?? [];

/** `dropped` counts the rows left out: GitHub lists a repository it has disabled, which no one may read. */
export const userReposOf = (json: unknown): { rows: UserRepo[]; dropped: number } | null => {
    if (!Array.isArray(json)) return null;
    const rows = json.flatMap((item) => {
        const r = repoRowShape.safeParse(item).data;
        return r && !r.disabled ? [{ id: r.node_id, owner: r.owner.login, name: r.name, private: r.private }] : [];
    });
    return { rows, dropped: json.length - rows.length };
};

export const openCountsOf = (json: unknown): Map<string, number> | null => {
    const nodes = openCountsShape.safeParse(json).data?.data?.nodes;
    if (!nodes) return null;
    return new Map(
        nodes.flatMap((node) => {
            const count = openCountShape.safeParse(node).data;
            return count ? [[count.id, count.pullRequests.totalCount] as const] : [];
        })
    );
};

// Null when the answer lacks the repository or a group `asked` for.
export const repoPrsOf = (json: unknown, asked: readonly GroupName[]): RepoPrs | null => {
    const repository = repoPrsShape.safeParse(json).data?.data?.repository;
    const groups = asked.flatMap((g) => (repository?.[g] ? [[g, pagedOf(repository[g], prSummaryOf)] as const] : []));
    if (!repository || groups.length < asked.length) return null;
    return { private: repository.isPrivate, ...Object.fromEntries(groups) };
};
