import { describe, expect, it } from "@jest/globals";
import { getOrThrow, groupToMap, lookup, own } from "./maps.ts";

describe("getOrThrow", () => {
    const map = new Map<string, unknown>([["a", 1], ["zero", 0], ["empty", ""], ["no", false], ["nothing", null]]);

    it.each([
        ["a", 1],
        ["zero", 0],
        ["empty", ""],
        ["no", false],
        ["nothing", null],
    ])("gives back the value stored at %s, falsy or not", (key, value) => {
        expect(getOrThrow(map, key)).toBe(value);
    });

    it("throws on a key with no entry", () => {
        expect(() => getOrThrow(map, "missing")).toThrow("no entry for missing");
    });
});

describe("groupToMap", () => {
    it("groups in the order keys are first met, integer-like ones too", () => {
        const groups = groupToMap(["b1", "a1", "10", "b2", "2"], (s) => (/^\d/.test(s) ? s : s[0]));
        expect([...groups]).toEqual([["b", ["b1", "b2"]], ["a", ["a1"]], ["10", ["10"]], ["2", ["2"]]]);
    });

    it("keeps keys a record would inherit as plain keys", () => {
        expect(groupToMap(["constructor", "__proto__"], (s) => s).get("__proto__")).toEqual(["__proto__"]);
    });
});

describe("lookup", () => {
    const table = lookup({ a: 1, zero: 0 });

    it.each([
        ["a", 1],
        ["zero", 0],
        ["b", undefined],
        ["constructor", undefined],
        ["toString", undefined],
        ["hasOwnProperty", undefined],
        ["valueOf", undefined],
        ["__proto__", undefined],
    ])("answers %j with the table's own entry: %j", (key, value) => {
        expect(table(key)).toBe(value);
    });

    it("answers a key named like an object's own member when the table has it", () => {
        const tokens = lookup({ constructor: "keyword", ["__proto__"]: "odd" });
        expect([tokens("constructor"), tokens("__proto__"), tokens("toString")]).toEqual(["keyword", "odd", undefined]);
    });
});

describe("own", () => {
    const table: { a: number; b: (n: number) => string } = { a: 1, b: (n) => `${n}` };
    const anyKey: Record<string, unknown> = table;

    it.each(["constructor", "toString", "hasOwnProperty", "valueOf", "__proto__"])("answers %j, which the table lacks, with undefined", (key) => {
        expect(own(anyKey, key)).toBeUndefined();
    });

    it("answers a key's own entry with that entry's type, a table's own `constructor` key included", () => {
        const a: number | undefined = own(table, "a");
        const b: ((n: number) => string) | undefined = own(table, "b");
        const keyword: string | undefined = own({ constructor: "keyword" }, "constructor");
        expect([a, b?.(2), keyword]).toEqual([1, "2", "keyword"]);
    });
});
