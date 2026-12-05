import { minBy } from "../../vendor/es-toolkit.ts";
import { centreOf, distance, right, union, type Point, type Rect, type Size } from "../core/geometry.ts";

export const wantedRect = (view: Rect | null, size: Size): Rect =>
    view ? { x: Math.round(view.x + view.width * 0.06), y: Math.round(view.y + view.height * 0.08), ...size } : { x: 0, y: 0, ...size };

export const spotBeside = (wanted: Rect, others: readonly Rect[], margin: number): Point => {
    if (others.length === 0) return { x: wanted.x, y: wanted.y };
    const all = union(others);
    return { x: right(all) + margin, y: wanted.y };
};

export const cornerAt = (bounds: Point, card: Point, corner: Point): Point => ({ x: bounds.x + corner.x - card.x, y: bounds.y + corner.y - card.y });

export const nearestTo = <K>(cards: readonly { key: K; rect: Rect | undefined }[], to: Point): K | undefined =>
    minBy(cards, ({ rect }) => (rect ? distance(centreOf(rect), to) : Infinity))?.key;
