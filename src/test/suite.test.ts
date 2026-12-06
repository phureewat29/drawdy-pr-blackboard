import { describe, expect, it } from "@jest/globals";
import { srcDocOf } from "./fake-host.ts";
import { present } from "./result.ts";
import { calls, fresh, gate, idsFrom, loaded } from "./suite.ts";

describe("a suite's values", () => {
    const made = calls(() => ({ at: Date.now() }));
    const once = loaded(made);
    const each = fresh(made);

    it("makes a loaded value once and a fresh one for each test", () => {
        expect([once() === once(), each() === each()]).toEqual([true, true]);
    });

    it("makes a fresh value again for the next test, the loaded one kept", () => {
        expect(made.calls.length).toBe(3);
    });

    it("names what was missing", () => {
        expect(() => present(undefined, "the PR card")).toThrow("expected the PR card, got none");
    });
});

describe("the shared stand-ins", () => {
    it("keeps each call's arguments, in order", () => {
        const add = calls((a: number, b: number) => a + b);
        expect([add(1, 2), add(3, 4), add.calls]).toEqual([3, 7, [[1, 2], [3, 4]]]);
    });

    it("numbers ids from a prefix", () => {
        const next = idsFrom("e");
        expect([next(), next(), next()]).toEqual(["e0", "e1", "e2"]);
    });

    it("lets through at once while open, and holds every waiter while closed until it opens", async () => {
        const g = gate();
        const passed: string[] = [];
        await g.pass();
        g.close();
        const waiting = [g.pass().then(() => passed.push("a")), g.pass().then(() => passed.push("b"))];
        await Promise.resolve();
        expect(passed).toEqual([]);
        g.open();
        await Promise.all(waiting);
        expect(passed).toEqual(["a", "b"]);
    });

    it("reads the page of a schema's one iframe", () => {
        const page = { type: "iframe", child: { srcDoc: "<p>card</p>" } } as const;
        expect(srcDocOf({ type: "column", children: [{ type: "row", children: [] }, page] })).toBe("<p>card</p>");
        expect(() => srcDocOf({ type: "row", children: [page, page] })).toThrow("expected one page in the schema, got 2");
    });
});
