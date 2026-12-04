import { describe, expect, it } from "@jest/globals";
import { named, type Unit } from "./pack.ts";

const unit = (name: string): Unit => ({
    id: `a.ts:${name}`,
    path: "a.ts",
    name,
    qname: name,
    kind: "class",
    start: 0,
    end: 1,
    startLine: 1,
    endLine: 1,
    nameLine: 1,
    docLine: 1,
    nameStart: 0,
    node: 0,
    valueNode: -1,
});

describe("named", () => {
    const foo = unit("Foo");
    const ctor = unit("Foo.constructor");

    it("names the unit by the ref given", () => {
        expect(named(foo, "type")).toStrictEqual([{ ref: "type", units: [foo] }]);
    });

    it.each([undefined, null])("names nothing for %s", (none) => {
        expect(named(none, "call", foo)).toEqual([]);
    });

    it("keeps an alt that differs from the unit", () => {
        expect(named(ctor, "call", foo)).toStrictEqual([{ ref: "call", units: [ctor], alt: foo }]);
    });

    it.each([["the unit itself", true], ["none", false]])("drops an alt that is %s, leaving no alt key", (_, same) => {
        expect(named(ctor, "call", same ? ctor : undefined)[0]).not.toHaveProperty("alt");
    });
});
