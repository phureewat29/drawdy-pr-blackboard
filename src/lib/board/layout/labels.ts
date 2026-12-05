/** Labels sit beside an inner bend: a drag moves only the string's ends, so the curve there stays as it is. */

import { pathHits, SPLINE_STEPS } from "../curve.ts";
import { sortBy } from "../../../vendor/es-toolkit.ts";
import { getOrThrow } from "../../core/maps.ts";
import { wordOf, type Link } from "../review.ts";
import { LAYOUT } from "./measures.ts";
import { inflate, overlaps, type Point, type Rect } from "../../core/geometry.ts";
import type { DrawnString } from "./strings.ts";

export type TextSpot = { x: number; y: number; text: string; fontSize: number; width: number; height: number };

export const textRect = (t: TextSpot): Rect => ({ x: t.x, y: t.y, width: t.width, height: t.height });

// Drawdy's handwriting face runs a little over half an em a character.
const textWidth = (text: string, fontSize: number) => Math.ceil([...text].length * fontSize * 0.56) + 4;

const innerBends = (s: DrawnString): number[] => {
    const middle = (s.bend.length - 1) / 2;
    return sortBy(s.bend.map((_, i) => i).filter((i) => i > 0 && i < s.bend.length - 1), [(i) => Math.abs(i - middle)]);
};

const curveNear = (path: readonly Point[], i: number, lo: number, hi: number, axis: "x" | "y"): Point[] => {
    const inside = (k: number) => k >= 0 && k < path.length && path[k][axis] >= lo - 2 && path[k][axis] <= hi + 2;
    // The curve runs SPLINE_STEPS points from each of its points to the next: bend i is point (i + 1) × SPLINE_STEPS.
    const reach = (from: number, step: 1 | -1): number => (inside(from + step) ? reach(from + step, step) : from);
    const at = (i + 1) * SPLINE_STEPS;
    return path.slice(reach(at, -1), reach(at, 1) + 1);
};

const spotsBeside = (s: DrawnString, i: number, text: string): TextSpot[] => {
    const { size, height, flat, steep } = LAYOUT.label;
    const width = textWidth(text, size);
    const [before, bend, after] = [s.bend[i - 1], s.bend[i], s.bend[i + 1]];
    const spot = (x: number, y: number): TextSpot => ({ x: Math.round(x), y: Math.round(y), text, fontSize: size, width, height });
    if (Math.abs(after.y - before.y) > Math.abs(after.x - before.x)) {
        const y = bend.y - height / 2;
        const xs = curveNear(s.path, i, y, y + height, "y").map((p) => p.x);
        return [spot(Math.max(bend.x, ...xs) + steep, y), spot(Math.min(bend.x, ...xs) - steep - width, y)];
    }
    const x = bend.x - width / 2;
    const ys = curveNear(s.path, i, x, x + width, "x").map((p) => p.y);
    return [spot(x, Math.min(bend.y, ...ys) - flat - height), spot(x, Math.max(bend.y, ...ys) + flat)];
};

const clearSpot = (t: TextSpot, own: DrawnString, others: readonly DrawnString[], boxes: readonly Rect[]): boolean => {
    const r = textRect(t);
    const padded = inflate(r, LAYOUT.clearance);
    return boxes.every((b) => !overlaps(padded, b)) && others.every((o) => !pathHits(o.path, padded)) && !pathHits(own.path, inflate(r, 2));
};

export const labelStrings = (strings: readonly DrawnString[], links: readonly Link[], cards: readonly Rect[]): (TextSpot | null)[] => {
    const linkOf = new Map(links.map((l) => [l.id, l]));
    return strings.reduce<(TextSpot | null)[]>((labels, s) => {
        const text = wordOf(getOrThrow(linkOf, s.link));
        const boxes = [...cards, ...labels.flatMap((t) => (t ? [textRect(t)] : []))];
        const others = strings.filter((o) => o !== s);
        const found = innerBends(s)
            .flatMap((i) => spotsBeside(s, i, text))
            .find((t) => clearSpot(t, s, others, boxes));
        return [...labels, found ?? null];
    }, []);
};
