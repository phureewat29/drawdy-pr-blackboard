import { bottom, distance, inflate, right, type Point, type Rect } from "../core/geometry.ts";

const catmullRom = (p0: number, p1: number, p2: number, p3: number, t: number): number => {
    const t2 = t * t;
    const t3 = t2 * t;
    return 0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (3 * p1 - 3 * p2 + p3 - p0) * t3);
};

// Drawdy's own: the points it draws for each stretch between two bends.
export const SPLINE_STEPS = 20;

// A copy of the host's (packages/editor, curves/catmull.ts), so the preview, clearance and clicks see what the board shows.
const catmullRomSpline = (waypoints: readonly Point[], steps: number): Point[] => {
    const n = waypoints.length;
    if (n <= 2) return waypoints.map((p) => ({ x: p.x, y: p.y }));
    const out: Point[] = [];
    // hot path: every point of every string routing tries; stretches flattened or one map over the points took 1.3x to 5x as long.
    for (let i = 0; i < n - 1; i++) {
        const p0 = waypoints[Math.max(0, i - 1)];
        const p1 = waypoints[i];
        const p2 = waypoints[i + 1];
        const p3 = waypoints[Math.min(n - 1, i + 2)];
        // hot path: one stretch's points, its last left to the next stretch but on the last.
        for (let s = 0; s <= (i === n - 2 ? steps : steps - 1); s++) {
            const t = s / steps;
            out.push({ x: catmullRom(p0.x, p1.x, p2.x, p3.x, t), y: catmullRom(p0.y, p1.y, p2.y, p3.y, t) });
        }
    }
    return out;
};

export const stringPath = (start: Point, bend: readonly Point[], end: Point): Point[] => catmullRomSpline([start, ...bend, end], SPLINE_STEPS);

// Never leaves [0, 1], so bends placed on it make no hooks.
export const smoothstep = (s: number): number => s * s * (3 - 2 * s);

// With no step, `misses` decides.
const entering = (from: number, step: number, lo: number, hi: number): number => {
    if (step === 0) return 0;
    return ((step > 0 ? lo : hi) - from) / step;
};

const leaving = (from: number, step: number, lo: number, hi: number): number => {
    if (step === 0) return 1;
    return ((step > 0 ? hi : lo) - from) / step;
};

const misses = (from: number, step: number, lo: number, hi: number): boolean => step === 0 && (from < lo || from > hi);

// Liang–Barsky clipping.
const segmentHits = (a: Point, b: Point, r: Rect): boolean => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const x1 = right(r);
    const y1 = bottom(r);
    if (misses(a.x, dx, r.x, x1) || misses(a.y, dy, r.y, y1)) return false;
    return Math.max(0, entering(a.x, dx, r.x, x1), entering(a.y, dy, r.y, y1)) <= Math.min(1, leaving(a.x, dx, r.x, x1), leaving(a.y, dy, r.y, y1));
};

export const pathHits = (path: readonly Point[], r: Rect): boolean => path.some((p, i) => i > 0 && segmentHits(path[i - 1], p, r));

export const pathClears = (path: readonly Point[], boxes: readonly Rect[], pad: number): boolean => boxes.every((r) => !pathHits(path, inflate(r, pad)));

// The length of `a` that runs closer than `within` to `b`.
export const nearRun = (a: readonly Point[], b: readonly Point[], within: number): number => {
    const chunks = chunksOf(b).map((c) => ({ ...c, points: b.slice(c.from - 1, c.to) }));
    const near = (p: Point) =>
        chunks.some((c) => p.x >= c.x0 - within && p.x <= c.x1 + within && p.y >= c.y0 - within && p.y <= c.y1 + within && distanceToSegments(p, c.points) < within);
    return a.reduce((run, p, i) => (i > 0 && near(p) ? run + distance(p, a[i - 1]) : run), 0);
};

const distanceToSegment = (p: Point, a: Point, b: Point): number => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = dx * dx + dy * dy;
    const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length));
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
};

const distanceToSegments = (p: Point, path: readonly Point[]): number =>
    path.reduce((best, q, i) => (i === 0 ? best : Math.min(best, distanceToSegment(p, path[i - 1], q))), Infinity);

export const distanceToPath = (p: Point, path: readonly Point[]): number => (path.length === 1 ? distance(p, path[0]) : distanceToSegments(p, path));

// Segments go in chunks, each with the box it spans, so crossings compare boxes before segments.
const CHUNK = 16;

type Chunk = { from: number; to: number; x0: number; x1: number; y0: number; y1: number };

const chunksOf = (path: readonly Point[]): Chunk[] => {
    const out: Chunk[] = [];
    // hot path: every string pair compared, straight lines included; Array.from over slices took 9x as long on two-point lines.
    for (let from = 1; from < path.length; from += CHUNK) {
        const to = Math.min(path.length, from + CHUNK);
        let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
        // hot path: the points of one chunk.
        for (let i = from - 1; i < to; i++) {
            x0 = Math.min(x0, path[i].x);
            x1 = Math.max(x1, path[i].x);
            y0 = Math.min(y0, path[i].y);
            y1 = Math.max(y1, path[i].y);
        }
        out.push({ from, to, x0, x1, y0, y1 });
    }
    return out;
};

const cross = (p: Point, q: Point, r: Point) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);

// Strictly between the ends: segments that only touch don't cross.
const crossingOf = (p1: Point, p2: Point, q1: Point, q2: Point): Point | null => {
    const d1 = cross(q1, q2, p1);
    const d2 = cross(q1, q2, p2);
    if (!((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0))) return null;
    const d3 = cross(p1, p2, q1);
    const d4 = cross(p1, p2, q2);
    if (!((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return null;
    const t = d1 / (d1 - d2);
    return { x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t };
};

const chunkCrossings = (a: readonly Point[], u: Chunk, b: readonly Point[], v: Chunk, counts: (at: Point) => boolean): number => {
    let n = 0;
    // hot path: each segment pair of two chunks whose boxes meet, for every string pair compared; as reduces it took 1.4x as long.
    for (let i = u.from; i < u.to; i++) {
        // hot path: v's segments against one of u's.
        for (let j = v.from; j < v.to; j++) {
            const at = crossingOf(a[i - 1], a[i], b[j - 1], b[j]);
            if (at && counts(at)) n++;
        }
    }
    return n;
};

const boxesMeet = (u: Chunk, v: Chunk) => !(u.x1 < v.x0 || v.x1 < u.x0 || u.y1 < v.y0 || v.y1 < u.y0);

// Crossings within `radius` of `near` don't count: strings that share an end meet there by design.
export const crossings = (a: readonly Point[], b: readonly Point[], near: readonly Point[] = [], radius = 0): number => {
    const [ca, cb] = [chunksOf(a), chunksOf(b)];
    const counts = (at: Point) => !near.some((e) => distance(e, at) <= radius);
    return ca.reduce((n, u) => cb.reduce((m, v) => (boxesMeet(u, v) ? m + chunkCrossings(a, u, b, v, counts) : m), n), 0);
};


