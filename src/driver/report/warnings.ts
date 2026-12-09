/** What a board can't show of its PR, as warnings: on the loading view as each is found, and on the PR card after. */

import { unpinnedText } from "../../lib/board/card.ts";
import { count, plural } from "../../lib/core/text.ts";
import { HOURLY, type Quota } from "../../lib/github/github.ts";
import { LIMITS, READ } from "../../lib/board/limits.ts";
import type { Review } from "../../lib/board/review.ts";
import type { Annotation } from "../../shared/protocol.ts";
import { isNotNil } from "../../vendor/es-toolkit.ts";
import type { Unread } from "./progress.ts";
import { clockOf } from "./when.ts";

const warning = (title: string, detail: string): Annotation => ({ title, detail });

/** At this many GitHub requests left or fewer, the loading view and the PR card say so. */
export const LOW_QUOTA = 10;

export const cardLimit = (unpinned: Review["unpinned"]): Annotation | null => {
    const text = unpinnedText(unpinned);
    return text ? warning("Card limit reached", `The board holds ${LIMITS.cards} cards: ${text}.`) : null;
};

/** `short` of the `left` files went unread because the token had too few GitHub requests left this hour. */
export const notRead = (left: number, short = 0): Annotation | null => {
    if (left === 0) return null;
    const why = short > 0 ? "Your token has too few GitHub requests left this hour to read them all" : `PR Blackboard reads up to ${count(READ.code)} code and ${count(READ.tests)} test files`;
    return warning(`${plural(left, "file")} not read`, `${why}, so some cards have no lines.`);
};

export const tooLong = (paths: readonly string[]): Annotation | null => {
    if (paths.length === 0) return null;
    const whose = paths.length === 1 ? "its" : "their";
    return warning(`${plural(paths.length, "file")} too long to read`, `Over ${count(READ.chars)} characters, so ${whose} cards have no lines.`);
};

export const notFound = (paths: readonly string[]): Annotation | null => {
    if (paths.length === 0) return null;
    const what = paths.length === 1 ? "it, so its" : "them, so their";
    return warning(`${plural(paths.length, "file")} not found`, `GitHub didn't send ${what} cards have no lines.`);
};

/** Changed code and test files whose diff GitHub left out: a very large one. */
export const noDiff = (review: Review): Annotation | null => {
    const n = review.files.filter((f) => !f.hasPatch && f.status !== "removed" && (f.role === "code" || f.role === "test") && f.lang !== "text" && f.additions + f.deletions > 0).length;
    return n > 0 ? warning(`No diff for ${plural(n, "file")}`, "GitHub leaves out diffs too large to show.") : null;
};

/** GitHub lists 3,000 of a PR's files at most. */
export const listCut = (review: Review): Annotation | null => {
    const total = review.pr.changedFiles;
    const shown = review.files.length;
    return total > shown ? warning(`GitHub lists ${count(shown)} of ${count(total)} files`, `The other ${count(total - shown)} aren't on the board.`) : null;
};

/** GitHub requests running low, until the count resets. */
export const quotaLow = (quota: Quota | null, now: number): Annotation | null => {
    if (!quota || quota.left > LOW_QUOTA || (quota.resetAt > 0 && quota.resetAt <= now)) return null;
    const title = quota.left === 0 ? "No GitHub requests left" : `${plural(quota.left, "GitHub request")} left`;
    const at = quota.resetAt > 0 ? ` Resets at ${clockOf(quota.resetAt)}.` : "";
    const allows = quota.limit > HOURLY.none ? `Your token allows ${count(quota.limit)} an hour.` : `GitHub allows this network ${quota.limit} an hour. A token allows ${count(HOURLY.token)}.`;
    return warning(title, `${allows}${at}`);
};

/**
 * Everything a board can't show, for its PR card, in the loading view's order: the card limit first, then what reading
 * the PR found, then what reading its files did; what reading left out only when this session read it.
 */
export const warningsOf = (review: Review, unread: Unread | undefined, quota: Quota | null, now: number): Annotation[] =>
    [cardLimit(review.unpinned), quotaLow(quota, now), listCut(review), notRead(unread?.left ?? 0, unread?.short ?? 0), tooLong(unread?.long ?? []), notFound(unread?.missing ?? []), noDiff(review)].filter(isNotNil);
