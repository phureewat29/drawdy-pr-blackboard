import { describe, expect, it } from "@jest/globals";
import { cycleScope, perKey, perObject } from "./memo.ts";
import { uniq } from "../../vendor/es-toolkit.ts";
import { calls } from "../../test/suite.ts";

type Node = { next: Node | null };

describe("perObject", () => {
    it("reads each object once", () => {
        const read: Node[] = [];
        const length: (n: Node) => number = perObject(-1, (n: Node) => (read.push(n), n.next ? 1 + length(n.next) : 1));
        const b: Node = { next: null };
        const a: Node = { next: b };
        expect([length(a), length(a), length(b)]).toEqual([2, 2, 1]);
        expect(read).toEqual([a, b]);
    });

    it("gives a read that asks for its own object's value `cycle`, and makes again what another object made of it once that object is made", () => {
        const length: (n: Node) => number = perObject(-1, (n: Node) => (n.next ? 1 + length(n.next) : 1));
        const c: Node = { next: null };
        const d: Node = { next: c };
        c.next = d;
        expect([length(c), length(d)]).toEqual([1, 2]);
    });

    it("keeps a value that is undefined", () => {
        const make = calls((): string | undefined => undefined);
        const find = perObject<object, string | undefined>("cycle", make);
        const o = {};
        expect([find(o), find(o)]).toEqual([undefined, undefined]);
        expect(make.calls).toHaveLength(1);
    });
});

describe("perKey", () => {
    it("reads each key of each object once", () => {
        const asked: string[] = [];
        const sum: (o: { n: number }, k: number) => number = perKey(0, (o: { n: number }, k: number) => (asked.push(`${o.n}:${k}`), k <= 0 ? o.n : o.n + sum(o, k - 1)));
        const a = { n: 1 };
        const b = { n: 10 };
        expect([sum(a, 2), sum(a, 1), sum(b, 1)]).toEqual([3, 2, 20]);
        expect(asked).toEqual(["1:2", "1:1", "1:0", "10:1", "10:0"]);
    });

    it("gives a read that asks for its own key `cycle`, per object, and makes again what another key made of it once that key is made", () => {
        const loop: (o: object, k: string) => string = perKey("cycle", (o: object, k: string): string => (k === "a" ? `a<${loop(o, "b")}>` : `b<${loop(o, "a")}>`));
        const o = {};
        expect([loop(o, "a"), loop(o, "b"), loop({}, "b")]).toEqual(["a<b<cycle>>", "b<a<b<cycle>>>", "b<a<cycle>>"]);
    });

    it("gives the same answers whichever key of a cycle is asked first, where each value is all its key reaches", () => {
        const next: Readonly<Record<string, readonly string[]>> = { a: ["b"], b: ["c"], c: ["a"] };
        const reach: (o: object, k: string) => string[] = perKey([], (o: object, k: string) => uniq([k, ...next[k].flatMap((x) => reach(o, x))]).sort());
        const forwards = {};
        const backwards = {};
        const answers = (o: object, order: string[]) => Object.fromEntries(order.map((k) => [k, reach(o, k)]));
        expect(answers(forwards, ["a", "b", "c"])).toEqual(answers(backwards, ["c", "b", "a"]));
        expect(reach(forwards, "b")).toEqual(["a", "b", "c"]);
    });
});

describe("cycleScope", () => {
    /** Each key's value names the values it reads, `…` for a key still being made; `made` lists each key as it is made. */
    const graph = (reads: Readonly<Record<string, readonly string[]>>) => {
        const made: string[] = [];
        const g = {};
        const value: (o: object, k: string) => string = cycleScope().perKey("…", (o: object, k: string) => {
            made.push(k);
            return `${k}(${(reads[k] ?? []).map((x) => value(o, x)).join(",")})`;
        });
        return { made, ask: (k: string) => value(g, k) };
    };

    it("keeps a value made while it read a key still being made only until that key is made, then makes it again from the key's own value", () => {
        const { made, ask } = graph({ a: ["b"], b: ["a"] });
        expect([ask("a"), ask("b"), ask("a"), ask("b")]).toEqual(["a(b(…))", "b(a(b(…)))", "a(b(…))", "b(a(b(…)))"]);
        expect(made).toEqual(["a", "b", "b"]);
    });

    it("keeps a value that read such a value only as long", () => {
        const { made, ask } = graph({ a: ["b", "c"], b: ["a"], c: ["b"] });
        expect([ask("a"), ask("c")]).toEqual(["a(b(…),c(b(…)))", "c(b(a(b(…),c(b(…)))))"]);
        expect(made).toEqual(["a", "b", "c", "c", "b"]);
    });

    it("keeps for good a value that read no key still being made, and one that read only its own", () => {
        const { made, ask } = graph({ a: ["b", "c"], b: ["c"], c: [], d: ["d"] });
        expect([ask("a"), ask("b"), ask("c"), ask("d"), ask("d")]).toEqual(["a(b(c()),c())", "b(c())", "c()", "d(…)", "d(…)"]);
        expect(made).toEqual(["a", "b", "c", "d"]);
    });

    it("makes a value once while its cycle's first key is being made, however often that asks for it", () => {
        const { made, ask } = graph({ a: Array<string>(50).fill("b"), b: ["a"] });
        ask("a");
        expect(made).toEqual(["a", "b"]);
    });

    it("leaves the scope as it was when a make throws: the key is made again when asked, and no later value is kept on the thrown one's account", () => {
        const reads: Readonly<Record<string, readonly string[]>> = { t: ["x"], x: [], a: ["b"], b: ["a", "x"] };
        const made: string[] = [];
        const g = {};
        const value: (o: object, k: string) => string = cycleScope().perKey("…", (o: object, k: string) => {
            made.push(k);
            if (k === "x" && made.length === 2) throw new Error("a bug");
            return `${k}(${reads[k].map((x) => value(o, x)).join(",")})`;
        });
        expect(() => value(g, "t")).toThrow("a bug");
        expect([value(g, "a"), value(g, "b")]).toEqual(["a(b(…,x()))", "b(a(b(…,x())),x())"]);
        expect(made).toEqual(["t", "x", "a", "b", "x", "b"]);
    });

    it("holds the rule across the scope's caches", () => {
        const scope = cycleScope();
        const made: string[] = [];
        const holder = {};
        const inner: (o: object, k: string) => string = scope.perKey("…", (_: object, k: string) => (made.push(k), `${k}(${outer(holder)})`));
        const outer: (o: object) => string = scope.perObject("…", (o: object) => (made.push("outer"), `outer(${inner(o, "k")})`));
        expect([outer(holder), inner(holder, "k")]).toEqual(["outer(k(…))", "k(outer(k(…)))"]);
        expect(made).toEqual(["outer", "k", "k"]);
    });
});
