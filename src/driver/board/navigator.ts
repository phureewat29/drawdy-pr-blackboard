/**
 * Moving around a review on the board. Nothing on the board changes when the reader moves. The board works without
 * the review, since the marks hold what clicks and strings need; the review (the panel's, or loaded when a pane first
 * opens) adds the steps, every link drawn or not, and the pane's pages.
 */

import { nameRect } from "../../lib/board/card.ts";
import type { Point, Rect } from "../../lib/core/geometry.ts";
import type { Review } from "../../lib/board/review.ts";
import { prKey } from "../../lib/github/pr-ref.ts";
import { ok, type Result } from "../../lib/core/result.ts";
import { OVERVIEW, stepAfter, stepCount, stepNumber, type Position } from "../../lib/board/steps.ts";
import { overviewBounds, overviewCamera, stepCamera, VIEW } from "../../lib/board/camera.ts";
import { isNotNil } from "../../vendor/es-toolkit.ts";
import { indexAt, rectsOf, type BoardRef, type Index } from "./board.ts";
import { fly, screenOf, viewportOf } from "../host/camera.ts";
import { createClicks } from "./clicks.ts";
import type { Ddp } from "../host/ddp.ts";
import { DONE, type Done, type Failure, type Refused } from "../report/failure.ts";
import type { ReadFile } from "../github/files.ts";
import { createPanes, type LoadReview } from "./panes.ts";
import type { Popover } from "./popover.ts";

export type Navigator = {
    board: () => BoardRef | null;
    review: () => Review | null;
    set: (index: Index | null, review?: Review | null) => void;
    attach: (review: Review) => void;
    /** Reads the marks again after cards were deleted or brought back: false when none is left. */
    refresh: () => Promise<Result<boolean, Refused>>;
    /** Indexes the board from its marks when it hasn't been yet: the panel names each link in its string's colour. */
    indexBoard: () => Promise<Result<void, Refused>>;
    /** A drawn string's colour, by index into `STRING_COLOURS`; null for a link with no string. */
    colourOf: (link: string) => number | null;
    /** How many of the board's cards are on the canvas, by their marks; by the review until the marks are read. */
    cards: () => number;
    /** The reader's step: 0 the overview, 1 the description, then the code; null for none yet, no review or a context card. */
    current: () => number | null;
    total: () => number;
    currentPin: () => string | null;
    /** Whether Previous and Next have a step to go to, skipping context and deleted cards. */
    hasPrevious: () => boolean;
    hasNext: () => boolean;
    /** Makes a card current, the camera staying where it is. */
    focus: (pin: string) => Promise<void>;
    next: () => Promise<Done>;
    previous: () => Promise<Done>;
    /** The overview (step 0), and a new board's landing: the PR card current, and one flight to the whole board. */
    overview: () => Promise<Done>;
    /** The description (step 1): the PR card current, and the camera on it. */
    description: () => Promise<Done>;
    follow: (link: string) => Promise<Done>;
    /** Opens Read all for the current card, at its first change. */
    readAll: () => Promise<Done>;
    /** Follows a click on the board. False when no clicked element is PR Blackboard's. */
    click: (ids: readonly string[], at: Point) => Promise<Result<boolean, Failure>>;
    closePopover: () => Promise<void>;
};

type NavigatorDeps = {
    ddp: Ddp;
    popover: Popover;
    changed: () => void;
    loadReview: LoadReview;
    readFile: ReadFile;
};

/** The board being read: its index once its marks are read, its review once loaded. */
type On = { board: BoardRef; index: Index | null; review: Review | null };

const NOWHERE: Position = { current: null, overviewing: false };

const sameBoard = (a: BoardRef, b: BoardRef): boolean => a.key === b.key && a.sha === b.sha;

const belongs = (review: Review, board: BoardRef): boolean => prKey(review.pr.ref) === board.key && review.pr.headSha === board.sha;

/** The board being read once the reader switches to `board`: the review already loaded stays when it is that board's. */
export const switched = (on: On | null, board: BoardRef): On => ({ board, index: null, review: on?.review && belongs(on.review, board) ? on.review : null });

/** The reader's place on `pin`'s card: null when the card is neither on the board nor in the review. */
export const onCard = (on: On | null, pin: string): Position | null =>
    on?.index?.pins.has(pin) || on?.review?.pins.some((p) => p.id === pin) ? { current: pin, overviewing: false } : null;

export const overviewOf = (index: Pick<Index, "pins">): Position => ({ current: index.pins.has("pr") ? "pr" : null, overviewing: true });

/** The card following `link` flies to: its far end from the card the reader is on, else the end it points to. */
export const across = (link: { from: string; to: string }, current: string | null): string => (current === link.to ? link.from : link.to);

/** The reader's place once the board's marks are read again: a current card that was deleted is current no more. */
export const keptOn = (at: Position, index: Pick<Index, "pins">): Position => (at.current && !index.pins.has(at.current) ? { ...at, current: null } : at);

/** Flies to `pin`'s card and, where they fit, the cards its strings join, or at least their names. */
const frameCard = async (ddp: Ddp, index: Index, pin: string) => {
    const el = index.pins.get(pin);
    const rect = el ? (await rectsOf(ddp, [el.id])).get(el.id) : undefined;
    if (!rect) return;
    const far = [...index.links.values()]
        .filter((l) => l.from === pin || l.to === pin)
        .map((l) => index.pins.get(l.from === pin ? l.to : l.from))
        .filter(isNotNil);
    const [screen, viewport, linked] = await Promise.all([screenOf(ddp), viewportOf(ddp), rectsOf(ddp, far.map((e) => e.id))]);
    const names = far.flatMap((e) => {
        const r = linked.get(e.id);
        if (!r) return [];
        const scale = e.height > 0 ? r.height / e.height : 1;
        return [nameRect(r, e.name, scale)];
    });
    const target = stepCamera(rect, screen, viewport, [...linked.values()], names);
    if (target) await fly(ddp, target);
};

/**
 * Flies to the whole board: the code cards whole, and the PR card from its top down to the lowest code card, so a long
 * description runs on below. The union comes from each card's own rect: Drawdy's `query-combined-rect` takes only the
 * top-left corner of every component after the first.
 */
const frameBoard = async (ddp: Ddp, index: Index) => {
    const [rects, screen] = await Promise.all([rectsOf(ddp, [...index.pins.values()].map((p) => p.id)), screenOf(ddp)]);
    const code = [...index.pins].filter(([pin]) => pin !== "pr").map(([, el]) => rects.get(el.id)).filter(isNotNil);
    const prEl = index.pins.get("pr");
    const bounds = overviewBounds(code, (prEl && rects.get(prEl.id)) ?? null);
    if (bounds) await fly(ddp, overviewCamera(bounds, screen), VIEW.overviewFlightMs);
};

type Place = { on: On | null; at: Position };

export const createNavigator = ({ ddp, popover, changed, loadReview, readFile }: NavigatorDeps): Navigator => {
    const place: Place = { on: null, at: NOWHERE };

    const switchTo = async (key: string, sha: string) => {
        const board = { key, sha };
        if (place.on && sameBoard(place.on.board, board)) return;
        place.on = switched(place.on, board);
        place.at = NOWHERE;
        await popover.close();
    };

    /** `board`'s index from its marks, kept only while the reader is still on it: null once they moved on. */
    const reindex = async (board: BoardRef): Promise<Result<Index | null, Refused>> => {
        const index = await indexAt(ddp, board);
        if (!index.ok) return index;
        if (!place.on || !sameBoard(place.on.board, board)) return ok(null);
        place.on = { ...place.on, index: index.value };
        return index;
    };

    /** The board's index, read from its marks the first time it's needed, and again when it lacks `id`. */
    const ensureIndex = async (id?: string): Promise<Result<Index | null, Refused>> => {
        const { on } = place;
        if (!on) return ok(null);
        if (on.index && (!id || on.index.ids.has(id))) return ok(on.index);
        return reindex(on.board);
    };

    const liveCard = async (pin: string): Promise<Rect | null> => {
        const el = place.on?.index?.pins.get(pin);
        if (!el) return null;
        return (await rectsOf(ddp, [el.id])).get(el.id) ?? null;
    };

    const attach = (review: Review) => {
        if (!place.on || !belongs(review, place.on.board)) return;
        place.on = { ...place.on, review };
        changed();
    };

    const moveTo = (position: Position) => {
        place.at = position;
        changed();
    };

    const panes = createPanes({
        popover,
        loadReview,
        readFile,
        place: { board: () => place.on?.board ?? null, review: () => place.on?.review ?? null, current: () => place.at.current, index: () => ensureIndex(), liveCard, attach },
    });

    const select = (pin: string): boolean => {
        const to = onCard(place.on, pin);
        if (!to) return false;
        moveTo(to);
        return true;
    };

    const stepTo = (delta: 1 | -1): string | null => {
        const index = place.on?.index;
        const review = place.on?.review;
        return review && index ? stepAfter(review, (pin) => index.pins.has(pin), place.at, delta) : null;
    };

    // Drawdy's selection goes before PR Blackboard moves the reader: a card left selected would disagree with the camera, and its toolbar would cover the card flown to.
    // A refusal is left unsaid: the move goes on.
    const deselect = () => ddp.call({ type: "command:scene:clear-selection" });

    const flyTo = async (pin: string) => {
        await popover.close();
        await deselect();
        const index = place.on?.index;
        if (select(pin) && index) await frameCard(ddp, index, pin);
    };

    const step = async (delta: 1 | -1): Promise<Done> => {
        const to = stepTo(delta);
        if (to === OVERVIEW) return overview();
        if (to) await flyTo(to);
        return DONE;
    };

    const follow = async (linkId: string): Promise<Done> => {
        const indexed = await ensureIndex();
        if (!indexed.ok) return indexed;
        const index = indexed.value;
        const link = index?.links.get(linkId) ?? place.on?.review?.links.find((l) => l.id === linkId);
        if (!link || !index) return DONE;
        const target = across(link, place.at.current);
        if (index.pins.has(target)) await flyTo(target);
        return DONE;
    };

    const click = createClicks({
        ddp,
        popover,
        panes,
        place: { switchTo, current: () => place.at.current, clicked: (pin) => moveTo({ current: pin, overviewing: false }), ensureIndex, follow, deselect },
    });

    const overview = async (): Promise<Done> => {
        const indexed = await ensureIndex();
        if (!indexed.ok) return indexed;
        const index = indexed.value;
        if (!index) return DONE;
        panes.moveOn();
        await popover.close();
        await deselect();
        moveTo(overviewOf(index));
        await frameBoard(ddp, index);
        return DONE;
    };

    const set = (index: Index | null, review: Review | null = null) => {
        const same = place.on && index && sameBoard(place.on.board, index);
        place.on = index ? { board: { key: index.key, sha: index.sha }, index, review } : null;
        if (!same) {
            place.at = NOWHERE;
            void popover.close();
        }
        changed();
    };

    return {
        board: () => place.on?.board ?? null,
        review: () => place.on?.review ?? null,
        set,
        attach,
        refresh: async () => {
            if (!place.on) return ok(false);
            const indexed = await reindex(place.on.board);
            if (!indexed.ok) return indexed;
            // The reader moved to another board meanwhile: nothing here to put away.
            const index = indexed.value;
            if (!index) return ok(true);
            place.at = keptOn(place.at, index);
            changed();
            return ok(index.pins.size > 0);
        },
        indexBoard: async () => {
            if (place.on?.index) return DONE;
            const indexed = await ensureIndex();
            if (!indexed.ok) return indexed;
            if (indexed.value) changed();
            return DONE;
        },
        colourOf: (link) => place.on?.index?.links.get(link)?.colour ?? null,
        cards: () => place.on?.index?.pins.size ?? place.on?.review?.pins.length ?? 0,
        current: () => {
            const step = place.on?.review ? stepNumber(place.on.review, place.at) : -1;
            return step < 0 ? null : step;
        },
        total: () => (place.on?.review ? stepCount(place.on.review) : 0),
        currentPin: () => place.at.current,
        hasPrevious: () => stepTo(-1) !== null,
        hasNext: () => stepTo(1) !== null,
        focus: async (pin) => void select(pin),
        next: () => step(1),
        previous: () => step(-1),
        overview,
        description: async () => {
            const indexed = await ensureIndex();
            if (!indexed.ok) return indexed;
            if (indexed.value?.pins.has("pr")) await flyTo("pr");
            return DONE;
        },
        follow,
        readAll: async () => (place.at.current ? panes.readAll(place.at.current, null) : DONE),
        click,
        closePopover: () => {
            panes.moveOn();
            return popover.close();
        },
    };
};
