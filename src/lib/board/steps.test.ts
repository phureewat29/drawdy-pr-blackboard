import { describe, expect, it } from "@jest/globals";
import { OVERVIEW, stepAfter, stepCount, stepNumber, type Position } from "./steps.ts";

const review: Parameters<typeof stepCount>[0] = {
    order: ["pr", "a", "ctx", "b", "test"],
    pins: [
        { id: "pr", kind: "pr" },
        { id: "a", kind: "change" },
        { id: "ctx", kind: "context" },
        { id: "b", kind: "change" },
        { id: "test", kind: "test" },
    ],
};

const on = (pin: string | null): Position => ({ overviewing: false, current: pin });
const OVER: Position = { overviewing: true, current: "pr" };
const everyCard = () => true;

describe("the steps through a review", () => {
    it.each([
        ["nowhere", on(null), 1, OVERVIEW],
        ["nowhere", on(null), -1, null],
        ["the overview", OVER, 1, "pr"],
        ["the overview", OVER, -1, null],
        ["the description", on("pr"), 1, "a"],
        ["the description", on("pr"), -1, OVERVIEW],
        ["a code card", on("a"), 1, "b"],
        ["a context card", on("ctx"), 1, "b"],
        ["a context card", on("ctx"), -1, "a"],
        ["the last card", on("test"), 1, null],
    ] as const)("from %s, going %i, goes to %p", (_, at, delta, to) => {
        expect(stepAfter(review, everyCard, at, delta)).toBe(to);
    });

    it("skips cards deleted from the board", () => {
        expect(stepAfter(review, (pin) => pin !== "b", on("a"), 1)).toBe("test");
        expect(stepAfter(review, (pin) => pin !== "pr", OVER, 1)).toBe("a");
    });

    it.each([
        [OVER, 0],
        [on("pr"), 1],
        [on("a"), 2],
        [on("b"), 3],
        [on("ctx"), -1],
        [on(null), -1],
    ] as const)("numbers %p as step %i of 5", (at, number) => {
        expect([stepNumber(review, at), stepCount(review)]).toEqual([number, 5]);
    });
});
