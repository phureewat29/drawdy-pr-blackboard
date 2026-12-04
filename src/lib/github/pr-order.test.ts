import { describe, expect, it } from "@jest/globals";
import { range } from "../../vendor/es-toolkit.ts";
import { closedOrder } from "./pr-order.ts";

// Times in minutes after a fixed start.
const pr = (number: number, closed: number, updated = closed) => ({ number, closedAt: at(closed), updatedAt: at(updated) });
const at = (minutes: number) => new Date(Date.UTC(2026, 0, 1) + minutes * 60_000).toISOString();
const numbers = (rows: readonly { number: number }[]) => rows.map((r) => r.number);

const mulberry32 = (state: number): number => {
    const a = Math.imul(state ^ (state >>> 15), 1 | state);
    const b = (a + Math.imul(a ^ (a >>> 7), 61 | a)) ^ a;
    return ((b ^ (b >>> 14)) >>> 0) / 4294967296;
};

describe("the closed PRs to show", () => {
    it("are none of none, with nothing held", () => {
        expect(closedOrder([], true)).toEqual({ shown: [], held: 0 });
        expect(closedOrder([], false)).toEqual({ shown: [], held: 0 });
    });

    it("are every row of a last page, most recently closed first, a tie by the higher number", () => {
        const { shown, held } = closedOrder([pr(1, 10, 50), pr(2, 30), pr(3, 30), pr(4, 20, 40)], false);
        expect(numbers(shown)).toEqual([3, 2, 4, 1]);
        expect(held).toBe(0);
    });

    it("hold a row closed no later than the oldest update loaded while GitHub has more: an unloaded PR may have closed after it", () => {
        // Updated 50, 40, 30: no unloaded PR was updated, so none closed, after 30.
        const page = [pr(1, 50), pr(2, 10, 40), pr(3, 30)];
        expect(closedOrder(page, true)).toEqual({ shown: [page[0]], held: 2 });
    });

    it("show a PR closed long ago but updated lately only when the oldest update loaded falls below its closing, or at the end", () => {
        const old = pr(7, 5, 100);
        const first = [old, pr(8, 90), pr(9, 80)];
        expect(numbers(closedOrder(first, true).shown)).toEqual([8]);
        const second = [...first, pr(10, 60), pr(11, 4, 50)];
        expect(numbers(closedOrder(second, true).shown)).toEqual([8, 9, 10]);
        const third = [...second, pr(12, 3)];
        expect(numbers(closedOrder(third, true).shown)).toEqual([8, 9, 10, 7, 11]);
        expect(numbers(closedOrder(third, false).shown)).toEqual([8, 9, 10, 7, 11, 12]);
    });

    it("hold a row closed at the very time of the oldest update: an unloaded PR closed then with a higher number comes first", () => {
        const loaded = [pr(5, 30), pr(3, 20)];
        expect(numbers(closedOrder(loaded, true).shown)).toEqual([5]);
        expect(numbers(closedOrder([...loaded, pr(9, 20)], false).shown)).toEqual([5, 9, 3]);
    });

    it("show a PR once when a later page repeats it", () => {
        const { shown, held } = closedOrder([pr(1, 50), pr(2, 40), pr(2, 40)], false);
        expect(numbers(shown)).toEqual([1, 2]);
        expect(held).toBe(0);
    });

    it("are always the start of the true closing order, page by page, over random repositories", () => {
        // A small PRNG, so a failure repeats: mulberry32, its state stepped before each draw.
        const prng = { state: 7 };
        const random = () => {
            prng.state = (prng.state + 0x6d2b79f5) | 0;
            return mulberry32(prng.state);
        };
        const int = (n: number) => Math.floor(random() * n);
        const pageEnds = (total: number, from: number): number[] => {
            if (from >= total) return [];
            const end = Math.min(total, from + 1 + int(10));
            return [end, ...pageEnds(total, end)];
        };
        const trial = () => {
            // Few distinct times, so closings and updates tie often; an update never comes before the closing.
            const all = Array.from({ length: 1 + int(60) }, (_, i) => {
                const closed = int(40);
                return pr(i + 1, closed, random() < 0.5 ? closed : closed + int(30));
            });
            const truth = numbers([...all].sort((a, b) => b.closedAt.localeCompare(a.closedAt) || b.number - a.number));
            // GitHub's order: by update, newest first, ties in no order this code may count on.
            const served = all.map((p) => ({ p, tie: random() })).sort((a, b) => b.p.updatedAt.localeCompare(a.p.updatedAt) || a.tie - b.tie);
            return pageEnds(served.length, 0).map((end) => {
                const more = end < served.length;
                const { shown, held } = closedOrder(served.slice(0, end).map((s) => s.p), more);
                return { got: { shown: numbers(shown), held }, want: { shown: more ? truth.slice(0, shown.length) : truth, held: end - shown.length } };
            });
        };
        const pages = range(300).flatMap(trial);
        expect(pages.map((p) => p.got)).toEqual(pages.map((p) => p.want));
    });
});
