import { crossings, nearRun, smoothstep } from "../curve.ts";
import { clamp } from "../../../vendor/es-toolkit.ts";
import { LAYOUT } from "./measures.ts";
import { bottom, distance, right, type Point, type Rect } from "../../core/geometry.ts";

/** R1 across, R1' detour, R2 up or down, R3 flat leftward in the bottom row, R4 back over (or under) both cards. */
export type Route = "R1" | "R1'" | "R2" | "R3" | "R4";

export type ColumnLane = { lo: number; hi: number; y: number };

const STAGES = [0.25, 0.5, 0.75];

const linear = (s: number) => s;

const hanging = (a: Point, b: Point, ease: (s: number) => number): Point[] => {
    const d = { x: b.x - a.x, y: b.y - a.y };
    const { share, min, max } = LAYOUT.sag;
    const sag = clamp(Math.hypot(d.x, d.y) * share, min, max);
    return STAGES.map((s) => ({ x: a.x + d.x * s, y: a.y + d.y * ease(s) + sag * 4 * s * (1 - s) }));
};

// R1 and R3: strings that share an end meet at their own angles.
export const acrossBends = (a: Point, b: Point): Point[] => hanging(a, b, linear);

// R1 leaving and arriving level, so it climbs mid-gap, clear of a card's side or the corner of a card beside an end.
export const levelBends = (a: Point, b: Point): Point[] => hanging(a, b, smoothstep);

export const upBends = (a: Point, b: Point): Point[] => STAGES.map((s) => ({ x: a.x + (b.x - a.x) * smoothstep(s), y: a.y + (b.y - a.y) * s }));

// R4: `side` -1 runs over both cards, 1 under them; `edge` is their top or bottom.
export const backBends = (a: Point, b: Point, edge: number, side: -1 | 1): Point[] => {
    const inward = (b.x - a.x) / 8;
    return [
        { x: a.x + inward, y: edge + side * LAYOUT.back.lead },
        { x: (a.x + b.x) / 2, y: edge + side * LAYOUT.back.top },
        { x: b.x - inward, y: edge + side * LAYOUT.back.lead },
    ];
};

const COURSE_STEP = 4;

/**
 * Smoothstep between columns, as it never overshoots; straight from the source and into the target, so strings sharing
 * an end meet at their own angles.
 */
const courseThrough = (a: Point, b: Point, columns: readonly ColumnLane[]): Point[] => {
    const leg = (p: Point, q: Point, ease: (s: number) => number): Point[] => {
        const points: Point[] = [];
        // hot path: a point every COURSE_STEP along each leg of every R1' course tried; Array.from took 4x as long on legs 100 to 1600 wide.
        for (let x = p.x + COURSE_STEP; x < q.x; x += COURSE_STEP) points.push({ x, y: p.y + (q.y - p.y) * ease((x - p.x) / (q.x - p.x)) });
        return [...points, q];
    };
    const exits = columns.map((c) => ({ x: c.hi + LAYOUT.detour.margin, y: c.y }));
    const starts = [a, ...exits];
    const through = columns.flatMap((c, i) => [...leg(starts[i], { x: c.lo - LAYOUT.detour.margin, y: c.y }, i > 0 ? smoothstep : linear), exits[i]]);
    return [a, ...through, ...leg(starts[columns.length], b, linear)];
};

// The polyline's ends are left out.
const evenlyAlong = (path: readonly Point[], length: number, count: number): Point[] => {
    const along = (k: number) => (k * length) / (count + 1);
    const points: Point[] = [];
    let walked = 0;
    // hot path: one walk along every R1' course tried; prefix lengths and a search per point took 3.6x as long on courses of 100 to 800 points.
    for (let i = 1, k = 1; i < path.length && k <= count; i++) {
        const [p, q] = [path[i - 1], path[i]];
        const d = distance(q, p);
        // hot path: the points this segment holds, in the same walk.
        while (k <= count && walked + d >= along(k)) {
            const t = (along(k) - walked) / (d || 1);
            points.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
            k++;
        }
        walked += d;
    }
    return points;
};

// Through bends this close together, Drawdy's curve follows the course.
export const throughBends = (a: Point, b: Point, columns: readonly ColumnLane[]): Point[] => {
    const course = courseThrough(a, b, columns);
    const length = course.slice(1).reduce((n, p, i) => n + distance(p, course[i]), 0);
    return evenlyAlong(course, length, Math.max(3, Math.round(length / LAYOUT.detour.step) - 1));
};

export const hooks = (route: Route, path: readonly Point[], start: Point, end: Point): boolean => {
    const axis = route === "R2" ? "y" : "x";
    const lo = Math.min(start[axis], end[axis]) - 2;
    const hi = Math.max(start[axis], end[axis]) + 2;
    return path.some((p) => p[axis] < lo || p[axis] > hi);
};

export const hugs = (path: readonly Point[], r: Rect): boolean => {
    const [tl, tr, br, bl] = [
        { x: r.x, y: r.y },
        { x: right(r), y: r.y },
        { x: right(r), y: bottom(r) },
        { x: r.x, y: bottom(r) },
    ];
    return [[tl, bl], [tr, br], [tl, tr], [bl, br]].some((edge) => nearRun(path, edge, LAYOUT.hug.near) >= LAYOUT.hug.run);
};

type Curve = { start: Point; end: Point; path: readonly Point[] };

const samePoint = (p: Point, q: Point) => Math.abs(p.x - q.x) < 0.5 && Math.abs(p.y - q.y) < 0.5;

export const sharedEnds = (a: Curve, b: Curve): Point[] => [a.start, a.end].filter((p) => samePoint(p, b.start) || samePoint(p, b.end));

// A crossing this near a shared end is a meeting, as strings into one point meet.
const MEET = 24;

export const stringCrossings = (a: Curve, b: Curve): number => crossings(a.path, b.path, sharedEnds(a, b), MEET);

export const crossingsAmong = <T>(items: readonly T[], cross: (a: T, b: T) => number): number =>
    items.reduce((n, a, i) => n + items.slice(i + 1).reduce((m, b) => m + cross(a, b), 0), 0);
