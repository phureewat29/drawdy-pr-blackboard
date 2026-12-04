import { describe, expect, it } from "@jest/globals";
import { calls } from "../../test/suite.ts";
import { firstResult, mapAllOrNull, reachable, runsOf } from "./lists.ts";

describe("firstResult", () => {
    it("gives the first result that is neither null nor undefined, falsy ones kept", () => {
        expect(firstResult([1, 2, 3, 4], (n) => (n > 2 ? n * 10 : null))).toBe(30);
        expect(firstResult(["a", "b"], (s) => (s === "b" ? "" : undefined))).toBe("");
        expect(firstResult([1, 2], () => null)).toBeUndefined();
        expect(firstResult([], () => 1)).toBeUndefined();
    });

    it("asks nothing after the first hit", () => {
        const ask = calls((n: number) => (n === 2 ? "two" : null));
        expect(firstResult([1, 2, 3, 4], ask)).toBe("two");
        expect(ask.calls).toEqual([[1], [2]]);
    });
});

describe("mapAllOrNull", () => {
    it("gives every value, in order, from any iterable", () => {
        expect(mapAllOrNull([1, 2, 3], (n) => n * 2)).toEqual([2, 4, 6]);
        expect(mapAllOrNull(new Map([["a", 1]]), ([k, v]) => `${k}${v}`)).toEqual(["a1"]);
    });

    it("gives null at the first null and asks nothing after it", () => {
        const ask = calls((n: number) => (n % 2 === 0 ? n / 2 : null));
        expect(mapAllOrNull([2, 3, 4], ask)).toBeNull();
        expect(ask.calls).toEqual([[2], [3]]);
    });

    it("keeps other falsy values", () => {
        expect(mapAllOrNull(["", "0"], (s) => (s ? Number(s) : s))).toEqual(["", 0]);
    });
});

describe("reachable", () => {
    const edges: Record<string, string[]> = { a: ["b", "c"], b: ["d", "a"], c: ["d", "e"], d: ["f"], e: [], f: ["c"] };

    it("gives each item once, breadth first, in the order met", () => {
        expect(reachable(["a"], (x) => edges[x] ?? [])).toEqual(["a", "b", "c", "d", "e", "f"]);
        expect(reachable(["e", "d", "e"], (x) => edges[x] ?? [])).toEqual(["e", "d", "f", "c"]);
    });

    it("asks each item for its neighbours once", () => {
        const ask = calls((x: string) => edges[x] ?? []);
        reachable(["a", "f"], ask);
        expect(ask.calls).toEqual([["a"], ["f"], ["b"], ["c"], ["d"], ["e"]]);
    });
});

describe("runsOf", () => {
    it("starts a run at the first item and wherever the test says", () => {
        expect(runsOf([1, 2, 4, 5, 6, 9], (n, before) => n !== before + 1)).toEqual([[1, 2], [4, 5, 6], [9]]);
        expect(runsOf([], () => true)).toEqual([]);
    });

    it("asks about each item after the first, with the one before it and its index", () => {
        const startsRun = calls((_item: string, _before: string, _i: number) => true);
        runsOf(["a", "b", "c"], startsRun);
        expect(startsRun.calls).toEqual([["b", "a", 1], ["c", "b", 2]]);
    });
});
