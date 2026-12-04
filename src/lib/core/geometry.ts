/** Boxes and points in canvas units. */

export type Point = { x: number; y: number };
export type Size = { width: number; height: number };
export type Rect = { x: number; y: number; width: number; height: number };

export const right = (r: Rect): number => r.x + r.width;
export const bottom = (r: Rect): number => r.y + r.height;
export const centreOf = (r: Rect): Point => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
export const topMiddle = (r: Rect): Point => ({ x: r.x + r.width / 2, y: r.y });
export const bottomMiddle = (r: Rect): Point => ({ x: r.x + r.width / 2, y: bottom(r) });

export const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

export const inflate = (r: Rect, by: number): Rect => ({ x: r.x - by, y: r.y - by, width: r.width + 2 * by, height: r.height + 2 * by });

export const overlaps = (a: Rect, b: Rect): boolean => a.x < right(b) && b.x < right(a) && a.y < bottom(b) && b.y < bottom(a);

export const union = (rects: readonly Rect[]): Rect => {
    const x = Math.min(...rects.map((r) => r.x));
    const y = Math.min(...rects.map((r) => r.y));
    return { x, y, width: Math.max(...rects.map(right)) - x, height: Math.max(...rects.map(bottom)) - y };
};

export const pathRect = (path: readonly Point[]): Rect => union(path.map((p) => ({ x: p.x, y: p.y, width: 0, height: 0 })));

export const othersThan = (placed: ReadonlyMap<string, Rect>, ...ids: string[]): Rect[] => [...placed].filter(([id]) => !ids.includes(id)).map(([, r]) => r);
