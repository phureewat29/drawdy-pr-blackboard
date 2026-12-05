import type { Pin } from "./review.ts";

// The overview has no card of its own.
export const OVERVIEW = "";
// The overview and the description.
const LEAD = 2;

export type Position = { overviewing: boolean; current: string | null };

type Steps = { order: readonly string[]; pins: readonly Pick<Pin, "id" | "kind">[] };

// Code cards only: the PR card is the description step, handled apart, and unchanged context is never a step.
export const stepsOf = (review: Steps): string[] =>
    review.order.filter((id) => {
        const kind = review.pins.find((p) => p.id === id)?.kind;
        return kind !== "context" && kind !== "pr";
    });

const indexIn = (order: readonly string[], at: Position): number => {
    if (at.overviewing) return 0;
    return at.current ? order.indexOf(at.current) : -1;
};

// From nowhere, the overview; null at either end.
export const stepAfter = (review: Steps, onBoard: (pin: string) => boolean, at: Position, delta: 1 | -1): string | null => {
    const order = [OVERVIEW, "pr", ...review.order.filter((id) => id !== "pr")];
    const steps = new Set(stepsOf(review));
    const isStep = (id: string) => id === OVERVIEW || ((id === "pr" || steps.has(id)) && onBoard(id));
    const from = indexIn(order, at);
    if (from < 0) return delta === 1 ? OVERVIEW : null;
    const ahead = delta === 1 ? order.slice(from + 1) : order.slice(0, from).reverse();
    return ahead.find(isStep) ?? null;
};

// -1 before the first step, and on a context card.
export const stepNumber = (review: Steps, at: Position): number => {
    if (at.overviewing) return 0;
    if (at.current === "pr") return 1;
    const code = at.current ? stepsOf(review).indexOf(at.current) : -1;
    return code < 0 ? -1 : LEAD + code;
};

export const stepCount = (review: Steps): number => LEAD + stepsOf(review).length;
