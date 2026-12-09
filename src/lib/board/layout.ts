/** Canvas units, relative to the review's top-left corner. */

import { pinCard, prCard } from "./card.ts";
import type { CardModel } from "./card/grid.ts";
import { crossingsAmong, stringCrossings } from "./layout/bends.ts";
import { colourStrings } from "./layout/colours.ts";
import { fileFrames, type FileFrame } from "./layout/frames.ts";
import { placeCards, type Spacing } from "./layout/columns.ts";
import { pathRect, union, type Point, type Rect, type Size } from "../core/geometry.ts";
import { LAYOUT } from "./layout/measures.ts";
import { labelStrings, textRect, type TextSpot } from "./layout/labels.ts";
import { drawStrings, type DrawnString } from "./layout/strings.ts";
import type { Review } from "./review.ts";
import { STRING_COLOURS } from "./palette.ts";

type StringStyle = { color: string; width: number; dash: "solid" | "dashed" };

// `colour` indexes `STRING_COLOURS`.
export type PlannedString = DrawnString & { label: TextSpot | null; style: StringStyle; colour: number };

export type BoardPlan = {
    pins: Map<string, Rect>;
    cards: Map<string, CardModel>;
    strings: PlannedString[];
    frames: FileFrame[];
    undrawn: string[];
    order: string[];
    bounds: Rect;
};

type Plannable = Pick<Review, "pr" | "files" | "pins" | "links" | "bands" | "unpinned">;

const styleOf = (s: DrawnString, color: string, review: Pick<Review, "pins">): StringStyle => ({
    color,
    width: 2,
    dash: review.pins.some((p) => p.kind === "context" && (p.id === s.from.pin || p.id === s.to.pin)) ? "dashed" : "solid",
});

const planWith = (review: Plannable, cards: Map<string, CardModel>, prSize: Size, spacing: Spacing): BoardPlan => {
    const { placed, order } = placeCards(review, cards, prSize, spacing);
    const { strings, undrawn } = drawStrings(review, cards, placed, order);
    const frames = fileFrames(review.pins, placed);
    const labels = labelStrings(strings, review.links, [...placed.values(), ...frames.map((f) => textRect(f.caption))]);
    const colours = colourStrings(strings, order);
    return {
        pins: placed,
        cards,
        strings: strings.map((s, i) => ({ ...s, label: labels[i], style: styleOf(s, STRING_COLOURS[colours[i]], review), colour: colours[i] })),
        frames,
        undrawn,
        order,
        bounds: union([...placed.values(), ...frames.map((f) => f.rect), ...labels.flatMap((t) => (t ? [textRect(t)] : [])), ...strings.map((s) => pathRect(s.path))]),
    };
};

export const planBoard = (review: Plannable): BoardPlan => {
    const cards = new Map(review.pins.filter((p) => p.kind !== "pr").map((p) => [p.id, pinCard(p, review)]));
    const prSize = prCard(review);
    const tangle = (plan: BoardPlan) => crossingsAmong(plan.strings, stringCrossings);
    const beats = (roomier: BoardPlan, best: BoardPlan) =>
        roomier.undrawn.length < best.undrawn.length || (roomier.undrawn.length === best.undrawn.length && tangle(roomier) < tangle(best));
    const first = planWith(review, cards, prSize, { gap: LAYOUT.columnGap, stack: LAYOUT.stack });
    return LAYOUT.roomier.reduce((best, spacing) => {
        if (best.undrawn.length === 0) return best;
        const roomier = planWith(review, cards, prSize, spacing);
        return beats(roomier, best) ? roomier : best;
    }, first);
};

export const shiftPlan = (plan: BoardPlan, to: Point): BoardPlan => {
    const dx = to.x - plan.bounds.x;
    const dy = to.y - plan.bounds.y;
    const r = <T extends Point>(v: T): T => ({ ...v, x: v.x + dx, y: v.y + dy });
    return {
        ...plan,
        pins: new Map([...plan.pins].map(([id, rect]) => [id, r(rect)])),
        strings: plan.strings.map((s) => ({ ...s, start: r(s.start), end: r(s.end), bend: s.bend.map(r), path: s.path.map(r), label: s.label && r(s.label) })),
        frames: plan.frames.map((f) => ({ ...f, rect: r(f.rect), caption: r(f.caption) })),
        bounds: r(plan.bounds),
    };
};
