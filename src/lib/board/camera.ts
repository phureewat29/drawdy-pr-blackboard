import { clamp, sortBy } from "../../vendor/es-toolkit.ts";
import { CARD, READ_ALL } from "./card/grid.ts";
import { bottom, centreOf, distance, right, union, type Point, type Rect, type Size } from "../core/geometry.ts";

/**
 * Screen px, but `room` and `readAll` are canvas units. Measured on drawdy.io: `panel` is Drawdy's 58 px button rail,
 * the 320 px panel and a margin; `minimap` sits in the bottom-left corner, with a 24 px margin. `minZoom` keeps a
 * card's 12.5 px code at 10 px or more on screen.
 */
export const VIEW = {
    toolbar: 64,
    panel: 392,
    minimap: { width: 196, height: 168 },
    room: 160,
    margin: 24,
    minZoom: 0.8,
    maxZoom: 1,
    flightMs: 450,
    overviewFlightMs: 550,
    readAll: { gap: 24, width: READ_ALL.width, maxHeight: 640, keep: 240, header: CARD.header, close: READ_ALL.close, grip: 120 },
} as const;

export type Camera = { rect: Rect; zoom: number };

const EPSILON = 1e-6;

/** The screen less Drawdy's toolbar and the panel's strip, in screen px. */
export const usable = (screen: Size): Rect => ({ x: 0, y: VIEW.toolbar, width: Math.max(1, screen.width - VIEW.panel), height: Math.max(1, screen.height - VIEW.toolbar) });

/** The canvas point at the usable view's top-left corner, and the zoom. */
type Frame = { x: number; y: number; zoom: number };

// Screen-shaped, so fitting the rect lands exactly on `zoom`.
const cameraOf = (screen: Size, { x, y, zoom }: Frame): Camera => ({
    rect: { x, y: y - VIEW.toolbar / zoom, width: screen.width / zoom, height: screen.height / zoom },
    zoom,
});

const fitZoom = (r: Rect, view: Rect) => Math.min(VIEW.maxZoom, (view.width - 2 * VIEW.margin) / r.width, (view.height - 2 * VIEW.margin) / r.height);

const centred = (r: Rect, view: Rect, zoom: number): Frame => ({ x: r.x - (view.width / zoom - r.width) / 2, y: r.y - (view.height / zoom - r.height) / 2, zoom });

// The starts at which a frame `size` long holds the stretch `start` to `start + length` whole, with `margin`.
const range = (start: number, length: number, size: number, margin: number) => ({ lo: start + length + margin - size, hi: start - margin });
const within = (v: number, r: { lo: number; hi: number }) => clamp(v, r.lo, r.hi);

const covered = (card: Rect, frame: Frame, view: Rect) => {
    const w = VIEW.minimap.width / frame.zoom;
    const floor = frame.y + view.height / frame.zoom;
    const top = floor - VIEW.minimap.height / frame.zoom;
    const across = Math.min(right(card), frame.x + w) - Math.max(card.x, frame.x);
    const down = Math.min(bottom(card), floor) - Math.max(card.y, top);
    return across > EPSILON && down > EPSILON ? across * down : 0;
};

const clearOfMinimap = (frame: Frame, card: Rect, keep: Rect, view: Rect, topFixed: boolean): Frame => {
    if (covered(card, frame, view) === 0) return frame;
    const margin = VIEW.margin / frame.zoom;
    const width = view.width / frame.zoom;
    const height = view.height / frame.zoom;
    const aside = { ...frame, x: within(card.x - VIEW.minimap.width / frame.zoom, range(keep.x, keep.width, width, margin)) };
    const up = { ...frame, y: within(bottom(card) - height + VIEW.minimap.height / frame.zoom, range(keep.y, keep.height, height, margin)) };
    const moved = (f: Frame) => Math.abs(f.x - frame.x) + Math.abs(f.y - frame.y);
    return sortBy(topFixed ? [aside] : [aside, up], [(f) => covered(card, f, view), moved])[0];
};

// `viewport` is the canvas rect the whole screen shows.
const inView = (r: Rect, screen: Size, viewport: Rect): boolean => {
    const zoom = screen.width / viewport.width;
    return r.x >= viewport.x && right(r) <= viewport.x + usable(screen).width / zoom && r.y >= viewport.y + VIEW.toolbar / zoom && bottom(r) <= bottom(viewport);
};

const shows = (r: Rect, screen: Size, viewport: Rect) => {
    const zoom = screen.width / viewport.width;
    return zoom >= VIEW.minZoom - EPSILON && inView(r, screen, viewport) && covered(r, { x: viewport.x, y: viewport.y + VIEW.toolbar / zoom, zoom }, usable(screen)) === 0;
};

// Rule 1: the card and the cards its strings join, framed together.
const groupFrame = (card: Rect, linked: readonly Rect[], view: Rect): Frame | null => {
    const group = union([card, ...linked]);
    const zoom = fitZoom(group, view);
    if (linked.length === 0 || zoom < VIEW.minZoom) return null;
    const frame = clearOfMinimap(centred(group, view, zoom), card, group, view, false);
    return covered(card, frame, view) === 0 ? frame : null;
};

type Taken = { zoom: number; shown: Rect; nearestLeft: Rect | undefined };

/**
 * Rule 2's zoom, then the joined cards' names, nearest first, while each fits at `minZoom` or closer. A tall card keeps
 * its top under the toolbar, so a name counts only within the stretch of the card in view.
 */
const takeInNames = (card: Rect, names: readonly Rect[], view: Rect) => {
    const fitted = clamp(Math.min(view.width / (card.width + 2 * VIEW.room), (view.height - 2 * VIEW.margin) / card.height), VIEW.minZoom, VIEW.maxZoom);
    const tall = card.height * fitted > view.height - 2 * VIEW.margin;
    const room = { width: view.width - 2 * VIEW.margin, height: view.height - 2 * VIEW.margin };
    const fits = (r: Rect, z: number) => r.width * z <= room.width + EPSILON && (tall ? r.y >= card.y && bottom(r) <= card.y + room.height / z : r.height * z <= room.height + EPSILON);
    const fromCard = (r: Rect) => distance(centreOf(r), centreOf(card));
    const takeIn = (taken: Taken, name: Rect): Taken => {
        const wanted = union([taken.shown, name]);
        const zoom = Math.min(taken.zoom, room.width / wanted.width, tall ? Infinity : room.height / wanted.height);
        if (zoom < VIEW.minZoom - EPSILON || !fits(wanted, zoom)) return { ...taken, nearestLeft: taken.nearestLeft ?? name };
        return { ...taken, zoom, shown: wanted };
    };
    const { zoom, shown, nearestLeft } = sortBy(names, [fromCard]).reduce<Taken>(takeIn, { zoom: fitted, shown: card, nearestLeft: undefined });
    return { zoom, tall, shown, nearestLeft };
};

// Rule 2's frame. The nearest name left out still pulls the frame its way, as far as `shown` allows.
const cardFrame = (card: Rect, view: Rect, { zoom, tall, shown, nearestLeft }: ReturnType<typeof takeInNames>): Frame => {
    const margin = VIEW.margin / zoom;
    const along = (at: "x" | "y", length: "width" | "height", size: number) => {
        const keep = range(shown[at], shown[length], size, margin);
        const mid = within(card[at] - (size - card[length]) / 2, keep);
        return nearestLeft ? within(within(mid, range(nearestLeft[at], nearestLeft[length], size, margin)), keep) : mid;
    };
    return { x: along("x", "width", view.width / zoom), y: tall ? card.y - margin : along("y", "height", view.height / zoom), zoom };
};

/**
 * Null when the card already shows whole at `minZoom` or closer, clear of the minimap. Clearing the minimap runs last
 * and wins over the names.
 */
export const stepCamera = (card: Rect, screen: Size, viewport: Rect | null, linked: readonly Rect[], names: readonly Rect[]): Camera | null => {
    if (viewport && shows(card, screen, viewport)) return null;
    const view = usable(screen);
    const group = groupFrame(card, linked, view);
    if (group) return cameraOf(screen, group);
    const taken = takeInNames(card, names, view);
    return cameraOf(screen, clearOfMinimap(cardFrame(card, view, taken), card, card, view, taken.tall));
};

export const overviewCamera = (bounds: Rect, screen: Size): Camera => {
    const view = usable(screen);
    return cameraOf(screen, centred(bounds, view, fitZoom(bounds, view)));
};

// The PR card counts only down to the lowest code card, so a long description runs on below the overview.
export const overviewBounds = (code: readonly Rect[], pr: Rect | null): Rect | null => {
    if (code.length === 0) return pr;
    const bounds = union(code);
    return pr ? union([bounds, { ...pr, height: clamp(bottom(bounds) - pr.y, 0, pr.height) }]) : bounds;
};

export const readAllRect = (card: Rect, pageHeight: number): Rect => ({
    x: right(card) + VIEW.readAll.gap,
    y: card.y,
    width: VIEW.readAll.width,
    height: Math.min(VIEW.readAll.maxHeight, Math.ceil(pageHeight)),
});

const readableAt = (wanted: Rect, screen: Size, viewport: Rect): boolean => {
    const zoom = screen.width / viewport.width;
    return inView(wanted, screen, viewport) && zoom >= VIEW.minZoom - EPSILON && zoom <= VIEW.maxZoom + EPSILON;
};

/**
 * Null when the pane and the card's right `keep` already show whole at `minZoom` to `maxZoom`. When not even `minZoom`
 * fits them, their top-left shows.
 */
export const readAllCamera = (card: Rect, pane: Rect, screen: Size, viewport: Rect | null): Camera | null => {
    const keep = Math.min(VIEW.readAll.keep, card.width);
    const wanted = union([{ x: right(card) - keep, y: card.y, width: keep, height: Math.min(card.height, pane.height) }, pane]);
    if (viewport && readableAt(wanted, screen, viewport)) return null;
    const view = usable(screen);
    const zoom = clamp(fitZoom(wanted, view), VIEW.minZoom, VIEW.maxZoom);
    const frame = centred(wanted, view, zoom);
    const margin = VIEW.margin / zoom;
    return cameraOf(screen, {
        x: wanted.width * zoom > view.width - 2 * VIEW.margin ? wanted.x - margin : frame.x,
        y: wanted.height * zoom > view.height - 2 * VIEW.margin ? wanted.y - margin : frame.y,
        zoom,
    });
};

/**
 * Clipped to the usable view, so Read all never covers the toolbar or the panel. CSS scales a box about its middle, so
 * the translation makes up for that.
 */
export const readAllFrame = (at: Point, zoom: number, size: Size, screen: Size): { clip: Rect; transform: string } => {
    const clip = usable(screen);
    const tx = Math.round((at.x - clip.x - (size.width / 2) * (1 - zoom)) * 100) / 100;
    const ty = Math.round((at.y - clip.y - (size.height / 2) * (1 - zoom)) * 100) / 100;
    return { clip, transform: `translate(${tx}px, ${ty}px) scale(${Math.round(zoom * 1e4) / 1e4})` };
};

// Keeps `grip` px of the dragged header clear of the panel and the screen's left edge, so it can be grabbed again.
export const dragLimit = (at: Point, header: Size, screen: Size): Point => {
    const view = usable(screen);
    const grip = VIEW.readAll.grip;
    return {
        x: clamp(at.x, grip - header.width, right(view) - grip),
        y: clamp(at.y, view.y, screen.height - header.height),
    };
};
