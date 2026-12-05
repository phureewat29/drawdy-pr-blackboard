import { describe, expect, it } from "@jest/globals";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parsePatch } from "./diff.ts";
import { testCases } from "./test-cases.ts";

const fixture = JSON.parse(readFileSync(join(process.cwd(), "src/test/fixtures/hono-5513.json"), "utf8"));
const patchOf = (path: string) => parsePatch(fixture.files.find((f: { filename: string }) => f.filename === path).patch);

describe("testCases", () => {
    it("reads test names, including it.each with the name on the next line", () => {
        const names = testCases(patchOf("src/hono.test.ts")).map((c) => `${c.t} ${c.name}`);
        expect(names).toContain("del Should throw Error if a non-Error object is thrown in a handler");
        expect(names).toContain("add Should pass a non-Error value thrown from a %s handler to onError as an Error cause");
        expect(names).toHaveLength(8);
    });
});
