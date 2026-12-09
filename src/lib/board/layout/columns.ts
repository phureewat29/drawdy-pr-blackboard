/**
 * One band per thread, callers left of what they call, its tests and file cards in the row under it; every other card
 * fills the bottom row. The PR card stands alone in the first column, so a tall one never pushes a card down.
 */

import { rowMiddle, type CardModel } from "../card/grid.ts";
import { crossings, pathClears, stringPath } from "../curve.ts";
import { groupBy, minBy, range, sortBy, sum } from "../../../vendor/es-toolkit.ts";
import { getOrThrow } from "../../core/maps.ts";
import type { CodePin, Link, LinkKind, Review } from "../review.ts";
import { laneRank } from "../review/lane-rank.ts";
import { crossingsAmong, upBends } from "./bends.ts";
import { LAYOUT } from "./measures.ts";
import { bottom, bottomMiddle, centreOf, othersThan, right, topMiddle, type Rect, type Size } from "../../core/geometry.ts";

export type Spacing = { gap: number; stack: number };

type Placement = {
    placed: Map<string, Rect>;
    order: string[];
};

type Laid = { id: string; rect: Rect }[];

const placedBy = (laid: Laid) => new Map(laid.map(({ id, rect }) => [id, rect]));

const placedWith = (placed: ReadonlyMap<string, Rect>, laid: Laid) => new Map([...placed, ...placedBy(laid)]);

type Placeable = Pick<Review, "files" | "pins" | "links" | "bands">;

type Sheet = {
    review: Placeable;
    code: readonly CodePin[];
    pinOf: (id: string) => CodePin;
    sizeOf: (id: string) => Size;
    /** Where a link's string leaves its card, from the card's top. */
    startOf: (l: Link) => number;
    spacing: Spacing;
    codeLeft: number;
};

const rectAt = (sheet: Sheet, id: string, x: number, y: number, width = sheet.sizeOf(id).width): Rect => ({ x: Math.round(x), y: Math.round(y), width, height: sheet.sizeOf(id).height });

const lowest = (placed: ReadonlyMap<string, Rect>) => Math.max(0, ...[...placed.values()].map(bottom));
const widest = (placed: ReadonlyMap<string, Rect>) => Math.max(0, ...[...placed.values()].map(right));

// Links that place a card level with the row that makes them; context links never do.
const FLOW_KINDS: readonly LinkKind[] = ["calls", "uses", "imports"];

// `at` is its pins' `column`.
type Column = { at: number; cards: string[]; left: number; width: number };

type BandColumns = {
    columns: Column[];
    ties: Link[];
    columnOf: (id: string) => Column;
    sheet: Sheet;
};

// Relative to the band's top.
type Tops = ReadonlyMap<string, number>;
// Each column's cards, top to bottom, indexed as `BandColumns.columns`.
type Orders = (readonly string[])[];

const columnsOf = (sheet: Sheet, members: readonly string[]): BandColumns => {
    const cardsIn = groupBy(members, (id) => sheet.pinOf(id).column);
    const columns = sortBy(Object.keys(cardsIn).map(Number), [(n) => n]).reduce<Column[]>((laid, at) => {
        const before = laid.at(-1);
        const left = before ? before.left + (before.width + sheet.spacing.gap) : sheet.codeLeft;
        return [...laid, { at, cards: cardsIn[at], left, width: Math.max(...cardsIn[at].map((id) => sheet.sizeOf(id).width)) }];
    }, []);
    const columnAt = new Map(columns.map((c) => [c.at, c]));
    const columnOf = (id: string) => getOrThrow(columnAt, sheet.pinOf(id).column);
    const ties = sheet.review.links.filter((l) => FLOW_KINDS.includes(l.kind) && members.includes(l.from) && members.includes(l.to) && columnOf(l.from) !== columnOf(l.to));
    return { columns, ties, columnOf, sheet };
};

const levelWithCaller = (band: BandColumns, l: Link, top: Tops) => getOrThrow(top, l.from) + band.sheet.startOf(l) - LAYOUT.header;
const levelWithCallee = (band: BandColumns, l: Link, top: Tops) => getOrThrow(top, l.to) + LAYOUT.header - band.sheet.startOf(l);

const fromLeft = (band: BandColumns, l: Link, id: string) => l.to === id && band.columnOf(l.from).at < band.columnOf(id).at;

const mean = (xs: readonly number[]): number | null => (xs.length === 0 ? null : sum(xs) / xs.length);

const pullFromLeft = (band: BandColumns, id: string, top: Tops) => mean(band.ties.filter((l) => fromLeft(band, l, id)).map((l) => levelWithCaller(band, l, top)));

const pullOfTie = (band: BandColumns, l: Link, id: string, top: Tops): number[] => {
    if (l.to === id) return [levelWithCaller(band, l, top)];
    if (l.from === id) return [levelWithCallee(band, l, top)];
    return [];
};

const pullFromBoth = (band: BandColumns, id: string, top: Tops) => mean(band.ties.flatMap((l) => pullOfTie(band, l, id, top)));

/**
 * A card's header goes level with the calling row nearest their mean, of those within `maxDrop`. A card no such row
 * calls starts at the top and its string slopes, so a long chain of calls doesn't turn into a staircase.
 */
const topsFor = (band: BandColumns, orders: Orders): Map<string, number> => {
    const level = (top: Tops, id: string): number => {
        const levels = band.ties.filter((l) => fromLeft(band, l, id) && top.has(l.from)).map((l) => levelWithCaller(band, l, top));
        const middle = sum(levels) / Math.max(1, levels.length);
        return minBy(levels.filter((y) => y <= LAYOUT.maxDrop), (y) => Math.abs(y - middle)) ?? 0;
    };
    const above = (top: Tops, before: string | undefined) => (before === undefined ? -Infinity : getOrThrow(top, before) + band.sheet.sizeOf(before).height);
    return orders
        .flatMap((ids) => ids.map((id, k) => ({ id, before: ids[k - 1] })))
        .reduce((top, { id, before }) => top.set(id, Math.max(level(top, id), above(top, before) + band.sheet.spacing.stack)), new Map<string, number>());
};

const tanglesOf = (band: BandColumns, top: Tops): number =>
    crossingsAmong(
        band.ties.map((l) => {
            const from = band.columnOf(l.from);
            return [
                { x: from.left + from.width, y: getOrThrow(top, l.from) + band.sheet.startOf(l) },
                { x: band.columnOf(l.to).left, y: getOrThrow(top, l.to) + LAYOUT.header },
            ];
        }),
        crossings
    );

const sortedByPull = (ids: readonly string[], pull: (id: string) => number | null, top: Tops): string[] =>
    sortBy(ids, [(id) => pull(id) ?? getOrThrow(top, id), (id) => getOrThrow(top, id)]);

const orderByCallers = (band: BandColumns): { orders: Orders; top: Tops } => {
    const { pinOf } = band.sheet;
    const byPath: Orders = band.columns.map((c) => sortBy(c.cards, [(id) => pinOf(id).path, (id) => pinOf(id).from]));
    return byPath.reduce(
        ({ orders, top }, ids, i) => {
            const sorted = orders.map((o, k) => (k === i ? sortedByPull(ids, (id) => pullFromLeft(band, id, top), top) : o));
            return { orders: sorted, top: topsFor(band, sorted) };
        },
        { orders: byPath, top: topsFor(band, byPath) }
    );
};

const untangle = (band: BandColumns, first: { orders: Orders; top: Tops }): { orders: Orders; top: Tops } => {
    const start = { ...first, tangles: tanglesOf(band, first.top) };
    const { best } = range(LAYOUT.sweeps).reduce(
        ({ current, best }) => {
            if (best.tangles === 0) return { current, best };
            const orders = current.orders.map((ids) => sortedByPull(ids, (id) => pullFromBoth(band, id, current.top), current.top));
            const top = topsFor(band, orders);
            const next = { orders, top, tangles: tanglesOf(band, top) };
            return { current: next, best: next.tangles < best.tangles ? next : best };
        },
        { current: start, best: start }
    );
    return best;
};

const reaches = (placed: ReadonlyMap<string, Rect>, id: string, rect: Rect, target: Rect): boolean => {
    const a = topMiddle(rect);
    const z = bottomMiddle(target);
    return a.y > z.y && pathClears(stringPath(a, upBends(a, z), z), othersThan(placed, id).filter((r) => r !== target), LAYOUT.clearance);
};

/**
 * Each card centred under the cards it links to when a string can rise from there, else under each of them in turn; a
 * card that links to none starts under its file's first card.
 */
const placeRowUnder = (sheet: Sheet, placed: ReadonlyMap<string, Rect>, b: number, members: readonly string[]): Laid => {
    const under = sheet.code.filter((p) => p.lane === "under" && p.band === b);
    if (under.length === 0) return [];
    const top = lowest(placed) + LAYOUT.underGap;
    const coveredBy = (p: CodePin) => sortBy(sheet.review.links.filter((l) => l.from === p.id && members.includes(l.to)).map((l) => getOrThrow(placed, l.to)), [(r) => r.x]);
    const fileLeft = (p: CodePin) => Math.min(...members.filter((id) => sheet.pinOf(id).path === p.path).map((id) => getOrThrow(placed, id).x));
    const centredUnder = (p: CodePin, xs: readonly number[]) => sum(xs) / Math.max(1, xs.length) - sheet.sizeOf(p.id).width / 2;
    const wantedX = (p: CodePin) => {
        const covered = coveredBy(p);
        return covered.length > 0 ? centredUnder(p, covered.map((r) => centreOf(r).x)) : fileLeft(p);
    };
    const row = sortBy(under, [wantedX, (p) => p.path, (p) => p.from]).reduce<{ id: string; x: number; rect: Rect }[]>((laid, p) => {
        const placedNow = placedWith(placed, laid);
        const before = laid.at(-1);
        const edge = before ? before.x + sheet.sizeOf(before.id).width : -Infinity;
        const covered = coveredBy(p);
        const spots = [wantedX(p), ...covered.map((r) => centredUnder(p, [centreOf(r).x]))].map((x) => Math.max(sheet.codeLeft, x, edge + LAYOUT.restSpacing));
        const rises = (x: number) => covered.some((r) => reaches(placedNow, p.id, rectAt(sheet, p.id, x, top), r));
        const x = spots.find(rises) ?? spots[0];
        return [...laid, { id: p.id, x, rect: rectAt(sheet, p.id, x, top) }];
    }, []);
    return row.map(({ id, rect }) => ({ id, rect }));
};

const placeBand = (sheet: Sheet, placed: ReadonlyMap<string, Rect>, b: number): Laid => {
    const members = sheet.code.filter((p) => p.lane === "flow" && p.band === b).map((p) => p.id);
    const floor = b === 0 ? 0 : lowest(placed) + LAYOUT.bandGap;
    const band = columnsOf(sheet, members);
    const { orders, top } = untangle(band, orderByCallers(band));
    const dy = floor - Math.min(...orders.flat().map((id) => getOrThrow(top, id)));
    // Column 0, the callers, keeps the code's left edge straight. Cards after it take their column's width,
    // so every string leaves a column from one edge, clear of wider cards above and below.
    const flow = band.columns.flatMap(({ at, left, width }, i) =>
        orders[i].map((id) => ({ id, rect: rectAt(sheet, id, left, getOrThrow(top, id) + dy, at === 0 ? sheet.sizeOf(id).width : width) }))
    );
    return [...flow, ...placeRowUnder(sheet, placedWith(placed, flow), b, members)];
};

type Spot = { id: string; x: number; top: number; right: number; bottom: number };

/**
 * File by file in `laneRank` order, each test after the file whose card it covers. A file's cards keep to one line when
 * one holds them, and files and lines stand `fileGap` apart, room for a file's frame.
 */
const placeBottomRow = (sheet: Sheet, placed: ReadonlyMap<string, Rect>): Laid => {
    const rest = sheet.code.filter((p) => p.lane === "rest");
    const rank = (k: number) => (p: CodePin) => laneRank(p, sheet.review.files)[k];
    const ranked = sortBy(rest, [rank(0), rank(1), rank(2)]);
    const covers = (t: CodePin) => sheet.review.links.find((l) => l.from === t.id && l.kind === "tests" && rest.some((p) => p.id === l.to))?.to;
    const runs = ranked
        .filter((p) => !(p.kind === "test" && covers(p)))
        .reduce<CodePin[][]>((done, p) => {
            const last = done.at(-1);
            return last && last[0].path === p.path ? [...done.slice(0, -1), [...last, p]] : [...done, [p]];
        }, []);
    const items = runs.flatMap((run) => {
        const tests = ranked.filter((t) => t.kind === "test" && run.some((p) => covers(t) === p.id));
        const file = [...run.map((p, i) => ({ p, gap: i === 0 ? LAYOUT.fileGap : LAYOUT.restSpacing })), ...tests.map((p) => ({ p, gap: LAYOUT.restTestSpacing }))];
        const width = sum(file.map(({ p, gap }, i) => (i === 0 ? 0 : gap) + sheet.sizeOf(p.id).width));
        return file.map((item, i) => ({ ...item, file: i === 0 ? width : null }));
    });
    const rowRight = sheet.codeLeft + Math.max(LAYOUT.minRowWidth, widest(placed) - sheet.codeLeft);
    const firstTop = placed.size === 0 ? 0 : lowest(placed) + LAYOUT.bandGap;
    const laid = items.reduce<Spot[]>((done, { p, gap, file }) => {
        const size = sheet.sizeOf(p.id);
        const line = done.at(-1);
        if (!line) return [{ id: p.id, x: sheet.codeLeft, top: firstTop, right: sheet.codeLeft + size.width, bottom: firstTop + size.height }];
        const wraps = line.right + gap + (file ?? size.width) > rowRight;
        const x = wraps ? sheet.codeLeft : line.right + gap;
        const top = wraps ? line.bottom + (file === null ? LAYOUT.restSpacing : LAYOUT.fileGap) : line.top;
        return [...done, { id: p.id, x, top, right: x + size.width, bottom: Math.max(wraps ? 0 : line.bottom, top + size.height) }];
    }, []);
    return laid.map(({ id, x, top }) => ({ id, rect: rectAt(sheet, id, x, top) }));
};

export const placeCards = (review: Placeable, cards: ReadonlyMap<string, CardModel>, prSize: Size, spacing: Spacing): Placement => {
    const code = review.pins.filter((p) => p.kind !== "pr");
    const pins = new Map(code.map((p) => [p.id, p]));
    const pr = review.pins.find((p) => p.kind === "pr");
    const sheet: Sheet = {
        review,
        code,
        pinOf: (id) => getOrThrow(pins, id),
        sizeOf: (id) => (id === "pr" ? prSize : getOrThrow(cards, id)),
        startOf: (l) => rowMiddle(cards.get(l.from)?.anchors[l.id] ?? -1),
        spacing,
        codeLeft: pr ? prSize.width + LAYOUT.columnGap : 0,
    };
    const bands = review.bands.reduce<Laid>((laid, _, b) => [...laid, ...placeBand(sheet, placedBy(laid), b)], []);
    const laid = [...bands, ...placeBottomRow(sheet, placedBy(bands))];
    // The PR card last, so the code's places never depend on it, but before the strings, so they clear it too.
    const prCard = pr ? [{ id: pr.id, rect: rectAt(sheet, pr.id, 0, 0) }] : [];
    return { placed: placedBy([...laid, ...prCard]), order: [...prCard, ...laid].map((c) => c.id) };
};
