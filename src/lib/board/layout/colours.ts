import { nearRun } from "../curve.ts";
import { sortBy, uniq } from "../../../vendor/es-toolkit.ts";
import { getOrMake, getOrThrow } from "../../core/maps.ts";
import { STRING_COLOURS } from "../palette.ts";
import { sharedEnds, stringCrossings } from "./bends.ts";
import { LAYOUT } from "./measures.ts";
import type { DrawnString } from "./strings.ts";

const neighboursOf = (strings: readonly DrawnString[]): ((pin: string) => ReadonlySet<string>) => {
    const { near, run } = LAYOUT.colour;
    const clash = (a: DrawnString, b: DrawnString) => sharedEnds(a, b).length > 0 || stringCrossings(a, b) > 0 || nearRun(a.path, b.path, near) >= run;
    const neighbours = new Map<string, Set<string>>();
    const meet = (pin: string, other: string) => getOrMake(neighbours, pin, () => new Set<string>()).add(other);
    strings.forEach((a, i) =>
        strings.slice(i + 1).forEach((b) => {
            if (a.from.pin === b.from.pin || !clash(a, b)) return;
            meet(a.from.pin, b.from.pin);
            meet(b.from.pin, a.from.pin);
        })
    );
    const none = new Set<string>();
    return (pin) => neighbours.get(pin) ?? none;
};

const freeColour = (taken: readonly number[]): number => {
    const uses = STRING_COLOURS.map((_, i) => taken.filter((t) => t === i).length);
    return uses.indexOf(Math.min(...uses));
};

// Greedy, the cards with the most neighbours first, then in board order, so a PR always gets the same colours.
export const colourStrings = (strings: readonly DrawnString[], order: readonly string[]): number[] => {
    const neighbours = neighboursOf(strings);
    const colour = sortBy(uniq(strings.map((s) => s.from.pin)), [(p) => -neighbours(p).size, (p) => order.indexOf(p)]).reduce(
        (colour, pin) => colour.set(pin, freeColour([...neighbours(pin)].flatMap((n) => colour.get(n) ?? []))),
        new Map<string, number>()
    );
    return strings.map((s) => getOrThrow(colour, s.from.pin));
};
