import { rowMiddle, type CardModel } from "../card/grid.ts";
import { pathClears, pathHits, stringPath } from "../curve.ts";
import { range, sortBy, uniqBy } from "../../../vendor/es-toolkit.ts";
import { runsOf } from "../../core/lists.ts";
import { getOrThrow } from "../../core/maps.ts";
import type { Lane, Link } from "../review.ts";
import { acrossBends, backBends, hooks, hugs, levelBends, throughBends, upBends, type ColumnLane, type Route } from "./bends.ts";
import { LAYOUT } from "./measures.ts";
import { bottom, bottomMiddle, inflate, othersThan, right, topMiddle, type Point, type Rect } from "../../core/geometry.ts";

// Anchors are shares of the card's width and height.
export type End = { pin: string; anchorX: number; anchorY: number };

// `lanes`: the lanes an R1' route takes.
export type Candidate = { route: Route; from: End; to: End; start: Point; end: Point; bend: Point[]; path: Point[]; lanes?: string[] };

type RouteBoard = {
    placed: ReadonlyMap<string, Rect>;
    cards: ReadonlyMap<string, CardModel>;
    /** `lo:y` of each lane taken, so strings through one gap run side by side. */
    lanes: ReadonlySet<string>;
};

type Ends = Pick<Candidate, "from" | "to" | "start" | "end">;

const endOn = (pin: string, r: Rect, p: Point): End => ({ pin, anchorX: (p.x - r.x) / r.width, anchorY: (p.y - r.y) / r.height });

const endsOf = (l: Link, A: Rect, B: Rect, start: Point, end: Point): Ends => ({ from: endOn(l.from, A, start), to: endOn(l.to, B, end), start, end });

const candidate = (route: Route, ends: Ends, bend: Point[]): Candidate => ({ route, ...ends, bend, path: stringPath(ends.start, bend, ends.end) });

// In the order they are tried.
export const routesOf = (board: RouteBoard, l: Link, fromLane: Lane): Candidate[] => {
    const A = getOrThrow(board.placed, l.from);
    const B = getOrThrow(board.placed, l.to);
    const fromRow = fromLane !== "flow";
    const rightward = B.x >= right(A) + LAYOUT.clearance;
    if (fromRow && bottom(B) <= A.y - LAYOUT.clearance) return [verticalRoute(l, A, B), ...(rightward ? acrossRoutes(board, l, A, B) : [])];
    if (rightward) return acrossRoutes(board, l, A, B);
    if (fromRow && B.y >= bottom(A) + LAYOUT.clearance) return [verticalRoute(l, A, B)];
    if (l.kind === "tests" && A.y === B.y && right(B) < A.x) return [flatRoute(l, A, B)];
    return backRoutes(l, A, B);
};

export const clears = (placed: ReadonlyMap<string, Rect>, c: Candidate): boolean =>
    !hooks(c.route, c.path, c.start, c.end) && pathClears(c.path, othersThan(placed, c.from.pin, c.to.pin), LAYOUT.clearance) && ![...placed.values()].some((r) => hugs(c.path, r));

const verticalRoute = (l: Link, A: Rect, B: Rect): Candidate => {
    const up = bottom(B) <= A.y;
    const ends = endsOf(l, A, B, up ? topMiddle(A) : bottomMiddle(A), up ? bottomMiddle(B) : topMiddle(B));
    return candidate("R2", ends, upBends(ends.start, ends.end));
};

const acrossRoutes = (board: RouteBoard, l: Link, A: Rect, B: Rect): Candidate[] => {
    const start = { x: right(A), y: A.y + rowMiddle(board.cards.get(l.from)?.anchors[l.id] ?? -1) };
    const end = { x: B.x, y: B.y + LAYOUT.header };
    const ends = endsOf(l, A, B, start, end);
    const direct = candidate("R1", ends, acrossBends(start, end));
    return [direct, candidate("R1", ends, levelBends(start, end)), ...detours(board, l, ends, direct)];
};

const columnsOf = (rects: readonly Rect[]): { lo: number; hi: number; cards: Rect[] }[] => {
    const byX = sortBy(rects, [(r) => r.x]);
    return runsOf(byX, (r, _, i) => byX.slice(0, i).every((q) => right(q) <= r.x)).map((cards) => ({ lo: cards[0].x, hi: Math.max(...cards.map(right)), cards: sortBy(cards, [(r) => r.y]) }));
};

// Each lane keeps `hug.near` from both cards, so it never reads as either one's border.
const laneSlots = (column: readonly Rect[]): number[] => {
    const { off, lane } = LAYOUT.detour;
    const between = column.slice(1).flatMap((r, i) => {
        const room = r.y - bottom(column[i]);
        const middle = (bottom(column[i]) + r.y) / 2;
        return [0, 1, -1, 2, -2].filter((k) => room / 2 - Math.abs(k * lane) >= LAYOUT.hug.near).map((k) => middle + k * lane);
    });
    const lowest = column[column.length - 1];
    const outside = range(4).flatMap((k) => [column[0].y - off - k * lane, bottom(lowest) + off + k * lane]);
    return [...between, ...outside].map((y) => Math.round(y));
};

type Column = { lo: number; hi: number; ideal: number; slots: number[] };

const LANE_PICKS: ((c: Column) => number)[] = [
    (c) => c.slots[0],
    (c) => c.slots.find((y) => y <= c.ideal) ?? c.slots[0],
    (c) => c.slots.find((y) => y >= c.ideal) ?? c.slots[0],
];

// A lane more than `detour.reach` off the straight line would make a long detour, so a column with none leaves no R1'.
const detours = (board: RouteBoard, l: Link, ends: Ends, direct: Candidate): Candidate[] => {
    const { start: a, end: b } = ends;
    const others = othersThan(board.placed, l.from, l.to).filter((r) => r.x > a.x && right(r) < b.x);
    if (!others.some((r) => pathHits(direct.path, inflate(r, LAYOUT.clearance)))) return [];
    const lineY = (x: number) => a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x || 1);
    const columns = columnsOf(others).map((column): Column => {
        const ideal = lineY((column.lo + column.hi) / 2);
        const slots = laneSlots(column.cards).filter((y) => !board.lanes.has(`${column.lo}:${y}`) && Math.abs(y - ideal) <= LAYOUT.detour.reach);
        return { lo: column.lo, hi: column.hi, ideal, slots: sortBy(slots, [(y) => Math.abs(y - ideal)]) };
    });
    if (columns.some((c) => c.slots.length === 0)) return [];
    const routes = LANE_PICKS.map((pick) => {
        const through: ColumnLane[] = columns.map((c) => ({ lo: c.lo, hi: c.hi, y: pick(c) }));
        return { ...candidate("R1'", ends, throughBends(a, b, through)), lanes: through.map((t) => `${t.lo}:${t.y}`) };
    });
    return uniqBy(routes, (r) => r.lanes.join(" "));
};

const backRoutes = (l: Link, A: Rect, B: Rect): Candidate[] => {
    const over = endsOf(l, A, B, topMiddle(A), topMiddle(B));
    const under = endsOf(l, A, B, bottomMiddle(A), bottomMiddle(B));
    return [
        candidate("R4", over, backBends(over.start, over.end, Math.min(A.y, B.y), -1)),
        candidate("R4", under, backBends(under.start, under.end, Math.max(bottom(A), bottom(B)), 1)),
    ];
};

const flatRoute = (l: Link, A: Rect, B: Rect): Candidate => {
    const ends = endsOf(l, A, B, { x: A.x, y: A.y + LAYOUT.header }, { x: right(B), y: B.y + LAYOUT.header });
    return candidate("R3", ends, acrossBends(ends.start, ends.end));
};
