/**
 * The panel's Rebuild and Clear, both refused while a rebuild runs: a board cleared or rebuilt under one would be
 * taken off, or land, under the other.
 *
 * A rebuild pins the new board where the old PR card stands, and only then takes the old board's elements off, found
 * by their marks: two undo steps, and a failure leaves the old board as it was. Its landing and a failure's words are
 * the reader's only while they still read this board; opens of other PRs never wait for it.
 *
 * Clear takes the board's elements off in one removal, so one undo brings them back. The reader's own notes stay, and
 * so does this device's copy of the review.
 */

import type { BoardPlan } from "../../lib/board/layout.ts";
import type { Review } from "../../lib/board/review.ts";
import { parsePrUrl, prKey, shortRef } from "../../lib/github/pr-ref.ts";
import type { Result } from "../../lib/core/result.ts";
import type { Access } from "../github/access.ts";
import { indexAt, markedAt, rectsOf, type BoardRef, type Index, type Sweeper } from "../board/board.ts";
import type { Ddp } from "../host/ddp.ts";
import { deferred } from "../../lib/core/promises.ts";
import { DONE, logShown, settle, type Done, type Failure } from "../report/failure.ts";
import type { Navigator } from "../board/navigator.ts";
import type { Rebuilding } from "../panel/view.ts";
import { pinBoard, type Pinning } from "../board/pinning.ts";
import { createJob, type Progress } from "../report/progress.ts";
import type { Reviews } from "../github/reviews.ts";
import type { Screens } from "../panel/screens.ts";
import { rebuildFailureOf } from "../report/words.ts";

export type BoardActionDeps = { ddp: Ddp; navigator: Navigator; screens: Screens; reviews: Reviews; pinning: Pinning; sweeper: Sweeper; access: Pick<Access, "view"> };

const replace = async ({ ddp, pinning, sweeper }: BoardActionDeps, on: BoardRef, review: Review, plan: BoardPlan | null, progress: Progress): Promise<Result<Index, Failure>> => {
    const old = await markedAt(ddp, on);
    if (!old.ok) return old;
    const card = old.value.find((e) => e.mark.part === "pr");
    const corner = card ? (await rectsOf(ddp, [card.id])).get(card.id) : undefined;
    const pinned = await pinBoard(pinning, review, plan, progress, corner);
    if (!pinned.ok) return pinned;
    const removed = await sweeper.remove(old.value.map((e) => e.id));
    if (!removed.ok) return removed;
    return indexAt(ddp, { key: prKey(review.pr.ref), sha: review.pr.headSha });
};

export const rebuildBoard = async (deps: BoardActionDeps): Promise<void> => {
    const { navigator, screens, reviews, access } = deps;
    const on = navigator.board();
    const ref = on ? parsePrUrl(on.key) : null;
    // Refused: the view goes again, so the panel's Rebuild, turned off at the press, shows what holds.
    if (!on || !ref || screens.rebuilding()) return screens.push();
    const landed = deferred<void>();
    const run: Rebuilding = { key: on.key, shortRef: shortRef(ref), job: createJob(), done: landed.promise };
    const progress = screens.beginRebuild(run);
    const reading = () => screens.phase() === "reading" && navigator.board()?.key === on.key;
    const swap = async (): Promise<Done> => {
        await navigator.closePopover();
        const loaded = await reviews.load(ref, progress, true);
        if (!loaded.ok) return loaded;
        const { review, plan } = loaded.value;
        screens.noteUnread(review, run.job.unread());
        const next = await replace(deps, on, review, plan, progress);
        if (!next.ok) return next;
        const seen = reading();
        screens.endRebuild(run);
        // The old board is gone: whoever still holds it moves to the new one; View file on one of its cards closes.
        if (navigator.board()?.key === on.key) {
            await navigator.closePopover();
            navigator.set(next.value, review);
        }
        return seen ? navigator.overview() : DONE;
    };
    const failed = (failure: Failure) => {
        logShown(failure);
        screens.endRebuild(run);
        // Away from that board, the reader's line names it, until their next action.
        screens.showError(rebuildFailureOf(failure, { now: Date.now(), access: access.view(), step: run.job.at() }, reading() ? null : run.shortRef));
    };
    const swapped = await settle(swap);
    // An open of this PR waits on `run.done`: it settles however showing the failure goes.
    try {
        if (!swapped.ok) failed(swapped.error);
    } finally {
        landed.resolve();
    }
};

export const clearBoard = async ({ ddp, navigator, screens, sweeper }: BoardActionDeps): Promise<Done | void> => {
    const on = navigator.board();
    // Refused while a rebuild runs: a new board would land after the old one went.
    if (!on || screens.rebuilding()) return screens.push();
    await navigator.closePopover();
    const elements = await markedAt(ddp, on);
    if (!elements.ok) return elements;
    const removed = await sweeper.remove(elements.value.map((e) => e.id));
    if (!removed.ok) return removed;
    navigator.set(null);
    screens.toParent();
    return DONE;
};
