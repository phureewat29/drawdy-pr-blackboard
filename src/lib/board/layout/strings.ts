import type { CardModel } from "../card/grid.ts";
import { crossings } from "../curve.ts";
import { groupBy, minBy, sortBy, sumBy } from "../../../vendor/es-toolkit.ts";
import type { Lane, Link, LinkKind, Review } from "../review.ts";
import { getOrThrow } from "../../core/maps.ts";
import { stringCrossings, type Route } from "./bends.ts";
import { LAYOUT } from "./measures.ts";
import { centreOf, distance, type Point, type Rect } from "../../core/geometry.ts";
import { clears, routesOf, type Candidate, type End } from "./routes.ts";

export type DrawnString = {
    link: string;
    kind: LinkKind;
    route: Route;
    from: End;
    to: End;
    start: Point;
    end: Point;
    bend: Point[];
    /** Always `stringPath(start, bend, end)`. */
    path: Point[];
};

// Near links make the strings that read best, so they are drawn before far ones are weighed against them.
const nearestFirst = (links: readonly Link[], placed: ReadonlyMap<string, Rect>, order: readonly string[]): Link[] =>
    sortBy(
        links.filter((l) => placed.has(l.from) && placed.has(l.to)),
        [(l) => distance(centreOf(getOrThrow(placed, l.from)), centreOf(getOrThrow(placed, l.to))), (l) => order.indexOf(l.from), (l) => order.indexOf(l.to)]
    );

// Past `fanIn` strings of one kind into one card (a type every handler uses), the far ones would only tangle.
const pastFanIn = (links: readonly Link[]): Set<string> =>
    new Set(Object.values(groupBy(links, (l) => `${l.to} ${l.kind}`)).flatMap((group) => group.slice(LAYOUT.fanIn).map((l) => l.id)));

const apart = (A: Rect, B: Rect) => !(A.x < B.x + B.width && B.x < A.x + A.width);

type Drawing = { strings: DrawnString[]; lanes: ReadonlySet<string>; curved: number; straight: number };

const NOTHING_DRAWN: Drawing = { strings: [], lanes: new Set(), curved: 0, straight: 0 };

export const drawStrings = (
    review: Pick<Review, "pins" | "links">,
    cards: ReadonlyMap<string, CardModel>,
    placed: ReadonlyMap<string, Rect>,
    order: readonly string[]
): { strings: DrawnString[]; undrawn: string[] } => {
    const laneOf = new Map<string, Lane>(review.pins.map((p) => [p.id, p.lane]));
    // A link gets no string once the strings, all told, would cross more often than straight lines between the same ends.
    const draw = (drawing: Drawing, l: Link): Drawing => {
        const curvedCrossings = (c: Candidate) => sumBy(drawing.strings, (o) => stringCrossings(c, o));
        const found = minBy(routesOf({ placed, cards, lanes: drawing.lanes }, l, getOrThrow(laneOf, l.from)).filter((c) => clears(placed, c)), curvedCrossings);
        if (!found) return drawing;
        const curved = drawing.curved + curvedCrossings(found);
        const straight = drawing.straight + sumBy(drawing.strings, (o) => crossings([found.start, found.end], [o.start, o.end]));
        if (curved > straight) return drawing;
        const { lanes: taken = [], ...route } = found;
        return { strings: [...drawing.strings, { link: l.id, kind: l.kind, ...route }], lanes: new Set([...drawing.lanes, ...taken]), curved, straight };
    };

    const links = nearestFirst(review.links, placed, order);
    const crowded = pastFanIn(links);
    // From the row under, a string rises to a card above its own card; one running sideways would cross the board, so it waits.
    const sideways = (l: Link) => laneOf.get(l.from) === "under" && apart(getOrThrow(placed, l.from), getOrThrow(placed, l.to));
    const held = new Set(links.filter((l) => !crowded.has(l.id) && sideways(l)));
    const first = links.reduce((drawing, l) => (held.has(l) || crowded.has(l.id) ? drawing : draw(drawing, l)), NOTHING_DRAWN);
    // A card with links never stands alone: one left with no string keeps its shortest sideways link that routes.
    const tied = (drawing: Drawing, id: string) => drawing.strings.some((s) => s.from.pin === id || s.to.pin === id);
    const { strings } = [...held].reduce((drawing, l) => (tied(drawing, l.from) ? drawing : draw(drawing, l)), first);
    const drawn = new Set(strings.map((s) => s.link));
    const tried = [...links.filter((l) => !held.has(l)), ...held];
    return { strings, undrawn: tried.filter((l) => !drawn.has(l.id)).map((l) => l.id) };
};
