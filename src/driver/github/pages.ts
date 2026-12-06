import type { GithubFailure, Paged } from "../../lib/github/github.ts";
import type { Result } from "../../lib/core/result.ts";
import type { Annotation, Page } from "../../shared/protocol.ts";
import { uniqBy } from "../../vendor/es-toolkit.ts";

/** How long a list stays fresh: its screen coming back within it asks GitHub nothing. */
const FRESH_MS = 60_000;

export type Pages<Row> = Paged<Row> & { loading: boolean };

/** GitHub's failure, when the rows a list kept need the panel to say why over them. */
export type Listed = Result<void, GithubFailure>;

/** A list's request that failed with its rows kept, a read again or a next page: Try again runs it again. */
export type Retry = { retry: (() => Promise<Listed>) | null };

export const pagesOf = <Row>(paged: Paged<Row>): Pages<Row> => ({ ...paged, loading: false });

/** Rows read before, kept on screen while their list is read again: a Show more under way on them is dropped. */
export const keptOf = <Row>(pages: Pages<Row> | null): Pages<Row> | null => pages && { ...pages, loading: false };

const moreOf = (pages: Pages<unknown>): Page<unknown>["more"] => {
    if (pages.cursor === null) return null;
    return pages.loading ? "loading" : "idle";
};

export const pageOf = <Row, Shown>(pages: Pages<Row>, rows: Shown[]): Page<Shown> => ({ rows, total: pages.total, more: moreOf(pages) });

/** The rows of `pages` and of the page after them, each once. */
export const extended = <Row>(pages: Pages<Row>, next: Paged<Row>, key: (row: Row) => number | string): Pages<Row> => ({
    rows: uniqBy([...pages.rows, ...next.rows], key),
    total: next.total,
    cursor: next.cursor,
    loading: false,
});

/** Whether a list read at `at` is fresh: a failed one never is. */
export const isFresh = (at: number, failure: Annotation | null, now: number): boolean => !failure && now - at < FRESH_MS;

/** Runs a list's next page; when GitHub fails it, Try again on that list asks for it again. */
export const retried = async (owner: Retry, request: () => Promise<Listed>): Promise<Listed> => {
    owner.retry = null;
    const listed = await request();
    if (!listed.ok) owner.retry = () => retried(owner, request);
    return listed;
};
