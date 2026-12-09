/** A frame round a file's cards where they sit together, its path above them, so a reviewer sees which cards share a file. */

import { groupBy, sortBy } from "../../../vendor/es-toolkit.ts";
import { inflate, overlaps, union, type Rect } from "../../core/geometry.ts";
import { getOrThrow } from "../../core/maps.ts";
import type { Pin } from "../review.ts";
import type { TextSpot } from "./labels.ts";
import { LAYOUT } from "./measures.ts";

export type FileFrame = { path: string; rect: Rect; caption: TextSpot };

// Drawdy's mono face runs about 0.6 em a character.
const MONO = 0.6;

const frameRound = (cards: readonly Rect[]): Rect => {
    const box = union(cards);
    const { pad, caption } = LAYOUT.frame;
    return { x: box.x - pad, y: box.y - caption, width: box.width + 2 * pad, height: box.height + caption + pad };
};

/** The path, or as much of its end as `room` holds from a folder on, so the file's own name always shows. */
const fitted = (path: string, room: number): string => {
    const fits = (text: string) => [...text].length * LAYOUT.frame.fontSize * MONO <= room;
    if (fits(path)) return path;
    const tails = [...path.matchAll(/\//g)].map((m) => `…${path.slice(m.index)}`);
    return tails.find(fits) ?? path.slice(path.lastIndexOf("/") + 1);
};

const captionOf = (path: string, rect: Rect): TextSpot => {
    const { pad, caption, fontSize } = LAYOUT.frame;
    const text = fitted(path, rect.width - 2 * pad);
    const height = Math.ceil(fontSize * 1.4);
    return { x: rect.x + pad, y: rect.y + Math.round((caption - height) / 2), text, fontSize, width: Math.ceil([...text].length * fontSize * MONO) + 4, height };
};

/**
 * A file with two or more cards is framed when one frame holds them all and no other file's card, and meets no frame
 * already drawn. Cards a thread spreads out stay unframed: a frame round part of a file would read as the whole of it.
 */
export const fileFrames = (pins: readonly Pin[], placed: ReadonlyMap<string, Rect>): FileFrame[] => {
    const cards = pins.map((p) => ({ path: p.kind === "pr" ? null : p.path, rect: getOrThrow(placed, p.id) }));
    const files = Object.entries(groupBy(cards.flatMap((c) => (c.path === null ? [] : [{ path: c.path, rect: c.rect }])), (c) => c.path)).filter(([, own]) => own.length >= 2);
    const framed = files.flatMap(([path, own]) => {
        const rect = frameRound(own.map((c) => c.rect));
        const room = inflate(rect, LAYOUT.clearance);
        return cards.some((c) => c.path !== path && overlaps(room, c.rect)) ? [] : [{ path, rect }];
    });
    return sortBy(framed, [(f) => f.rect.y, (f) => f.rect.x])
        .reduce<{ path: string; rect: Rect }[]>((drawn, f) => (drawn.some((d) => overlaps(inflate(d.rect, LAYOUT.clearance), f.rect)) ? drawn : [...drawn, f]), [])
        .map((f) => ({ ...f, caption: captionOf(f.path, f.rect) }));
};
