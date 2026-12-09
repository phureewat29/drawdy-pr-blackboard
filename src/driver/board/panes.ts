/**
 * View file: the pane beside a card with its whole file at the PR's head commit. A board with no review yet loads it
 * first, saying `Reading the PR…` when that takes a while, and why when it fails.
 */

import { fileMessage, filePane, firstLineOf, paneMessage, pinCard, readsWholeFile } from "../../lib/board/card.ts";
import type { Rect } from "../../lib/core/geometry.ts";
import type { Pin, Review } from "../../lib/board/review.ts";
import { ok, type Result } from "../../lib/core/result.ts";
import type { BoardRef, Index } from "./board.ts";
import { DONE, logShown, settle, type Done, type Failure, type Refused } from "../report/failure.ts";
import type { ReadFile } from "../github/files.ts";
import type { Popover, PopoverContent } from "./popover.ts";
import { annotationOf, sentenceOf } from "../report/words.ts";

/** The review of a board: this device's copy, else GitHub's, or why not. */
export type LoadReview = (key: string, sha: string) => Promise<Result<Review, Failure>>;

/** A pane says it is loading only when its page takes longer than this. */
const LOADING_AFTER_MS = 150;

type PaneBoard = {
    board: () => BoardRef | null;
    review: () => Review | null;
    current: () => string | null;
    index: () => Promise<Result<Index | null, Refused>>;
    liveCard: (pin: string) => Promise<Rect | null>;
    attach: (review: Review) => void;
};

export type Panes = {
    /**
     * The card's file, at head line `line` or the card's first line, beside `rect` or where the card is now; opened only
     * if the reader is still on the card and has asked the pane for nothing else since.
     */
    file: (pin: string, line: number | null, rect?: Rect | null) => Promise<Done>;
    /** The reader asked for something else: a page that arrives after opens nothing. */
    moveOn: () => void;
};

type PanesDeps = { popover: Popover; place: PaneBoard; loadReview: LoadReview; readFile: ReadFile };

export const createPanes = ({ popover, place, loadReview, readFile }: PanesDeps): Panes => {
    /** How many pages the reader has asked the pane for: a page arriving after a later ask opens nothing. */
    const asks = { count: 0 };
    const pinOf = (pin: string): Pin | undefined => place.review()?.pins.find((p) => p.id === pin);

    /**
     * Runs `work` for a page beside `pin`, showing `waiting` there when it takes a while: Drawdy refusing that page fails
     * it. The loading page goes when the reader has moved on.
     */
    const whileLoading = async <T>(pin: string, at: Rect, waiting: PopoverContent, work: () => Promise<Result<T, Failure>>): Promise<Result<T, Failure>> => {
        const loading: { shown: Promise<Result<void, Refused>> } = { shown: Promise.resolve(DONE) };
        const late = setTimeout(() => (loading.shown = popover.open(at, waiting)), LOADING_AFTER_MS);
        const done = await work().finally(async () => {
            clearTimeout(late);
            await loading.shown;
            if (place.current() !== pin && popover.shown() === waiting) await popover.close();
        });
        const placed = await loading.shown;
        return placed.ok ? done : placed;
    };

    /** Loads the review for a pane on `pin`: whether the reader is still on `pin`. A failure shows in the pane while they are. */
    const loadFor = async (wanted: BoardRef, pin: string, at: Rect, message: (text: string) => PopoverContent): Promise<Result<boolean, Failure>> => {
        const loaded = await settle(() =>
            whileLoading(pin, at, message("Reading the PR…"), async () => {
                const review = await loadReview(wanted.key, wanted.sha);
                if (review.ok && place.board() === wanted) place.attach(review.value);
                return review;
            })
        );
        if (loaded.ok) return ok(place.current() === pin);
        if (place.current() !== pin) return ok(false);
        logShown(loaded.error);
        const shown = await popover.open(at, message(sentenceOf(annotationOf(loaded.error, { now: Date.now() }))));
        return shown.ok ? ok(false) : shown;
    };

    /** Where `pin`'s pane opens, its pin and the review; null when the pane can't open. */
    const paneFor = async (pin: string, rect?: Rect | null): Promise<Result<{ at: Rect; pin: Pin; review: Review } | null, Failure>> => {
        const index = await place.index();
        if (!index.ok) return index;
        const at = rect ?? (await place.liveCard(pin));
        const board = place.board();
        if (!at || !board) return ok(null);
        const name = index.value?.pins.get(pin)?.name ?? pinOf(pin)?.name ?? "";
        const message = (text: string): PopoverContent => ({ ...paneMessage(name, text), pin });
        const ready = place.review() ? ok(true) : await loadFor(board, pin, at, message);
        if (!ready.ok) return ready;
        if (!ready.value) return ok(null);
        const found = pinOf(pin);
        const review = place.review();
        return ok(found && review ? { at, pin: found, review } : null);
    };

    const file = async (pin: string, line: number | null, rect?: Rect | null): Promise<Done> => {
        if (pin === "pr") return DONE;
        const mine = ++asks.count;
        const pane = await paneFor(pin, rect);
        if (!pane.ok) return pane;
        if (!pane.value || pane.value.pin.kind === "pr") return DONE;
        const { at, pin: found } = pane.value;
        const { headRepo, headSha, private: isPrivate } = pane.value.review.pr;
        const reading: PopoverContent = { ...fileMessage(found.path, headSha, "Reading the file…"), pin };
        const text = readsWholeFile(found, pane.value.review) ? await whileLoading(pin, at, reading, async () => ok(await readFile(headRepo, headSha, found.path, isPrivate))) : ok(null);
        if (!text.ok) return text;
        const review = place.review();
        if (place.current() !== pin || asks.count !== mine || !review) return DONE;
        return popover.open(at, { ...filePane(found, review, text.value, line ?? firstLineOf(pinCard(found, review))), pin });
    };

    return { file, moveOn: () => void asks.count++ };
};
