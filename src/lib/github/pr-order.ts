/**
 * A repository's closed and merged PRs, most recently closed first, exact across pages. GitHub can't order PRs by
 * `closedAt`, so they come by `updatedAt`, newest first. Closing a PR updates it, so no PR still unloaded closed after
 * U, the oldest update loaded: every row closed after U is in its final place. A row closed at U itself waits too, as
 * an unloaded PR closed in that same second, with a higher number, would come before it.
 */

import { sortBy, uniqBy } from "../../vendor/es-toolkit.ts";

type ClosedRow = { number: number; updatedAt: string; closedAt: string | null };

// The update stands in for a missing `closedAt`, as closing sets it.
const closedTime = (r: ClosedRow) => Date.parse(r.closedAt ?? r.updatedAt);

// A tie goes to the higher number. `held`: how many wait for a later page.
export const closedOrder = <Row extends ClosedRow>(loaded: readonly Row[], more: boolean): { shown: Row[]; held: number } => {
    const rows = uniqBy(loaded, (r) => r.number);
    const oldest = Math.min(...rows.map((r) => Date.parse(r.updatedAt)));
    const shown = sortBy(
        rows.filter((r) => !more || closedTime(r) > oldest),
        [(r) => -closedTime(r), (r) => -r.number]
    );
    return { shown, held: rows.length - shown.length };
};
