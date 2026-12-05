import { describe, expect, it } from "@jest/globals";
import { suiteSyntax } from "../../../test/suite-syntax.ts";
import { invariant } from "../../../vendor/es-toolkit.ts";
import { parseInputOf } from "../../pipeline/linking.ts";
import { factsOf } from "./facts.ts";
import type { FileFacts } from "./facts/file-facts.ts";

const syntax = suiteSyntax();
const facts = (path: string, lines: string[]): FileFacts => {
    const text = lines.join("\n");
    const input = parseInputOf(path, text);
    const t = input && syntax().parse(path, text, input);
    const f = t && factsOf(path, t);
    invariant(f, `${path} wasn't read`);
    return f;
};

describe("units", () => {
    it("are the declarations a card can stand for, with their lines, comments above included, and ids by name line", () => {
        const f = facts("src/a.ts", [
            "/** Runs. */",
            "export function run(x: number) {",
            "  const inner = () => x",
            "  return inner()",
            "}",
            "export class Box {",
            "  @logged",
            "  open(): void {}",
            "  get size() { return 1 }",
            "  close = () => 0",
            "}",
            "export type Mode = 1",
            "export const LIMIT = 3",
            "export const api = {",
            "  read() {},",
            "  write: function () {},",
            "}",
            "export namespace Space {}",
            "function over(a: string): void",
            "function over(a: number): void",
            "function over(a: unknown) {}",
        ]);
        expect(f.units.map((u) => `${u.id} ${u.kind} ${u.qname} ${u.docLine}-${u.endLine}`)).toEqual([
            "src/a.ts:2 function run 1-5",
            "src/a.ts:6 class Box 6-11",
            "src/a.ts:8 method Box.open 7-8",
            "src/a.ts:9 method Box.size 9-9",
            "src/a.ts:10 method Box.close 10-10",
            "src/a.ts:12 type Mode 12-12",
            "src/a.ts:13 value LIMIT 13-13",
            "src/a.ts:14 value api 14-17",
            "src/a.ts:15 method api.read 15-15",
            "src/a.ts:16 method api.write 16-16",
            "src/a.ts:18 namespace Space 18-18",
            "src/a.ts:19 function over 19-21",
        ]);
    });

    it("include prototype methods, through an alias of the prototype too, and CommonJS exports", () => {
        const f = facts("lib/e.js", [
            "function Emitter() {}",
            "Emitter.prototype.on = function on() {}",
            "const proto = Emitter.prototype",
            "proto.emit = function emit() {}",
            "module.exports.isAudit = function () {}",
        ]);
        expect(f.units.map((u) => `${u.kind} ${u.qname}`)).toEqual(["function Emitter", "method Emitter.prototype.on", "value proto", "method proto.emit", "function module.exports.isAudit"]);
    });

    // Two units on one line take their names, then a count: each card keeps an id of its own.
    it("have ids of their own, two of one name on one line too", () => {
        const f = facts("src/a.ts", ["class A { f() {} } class B { f() {} }"]);
        expect(f.units.map((u) => `${u.qname} ${u.id}`)).toEqual(["A src/a.ts:1", "A.f src/a.ts:1:f", "B src/a.ts:1:B", "B.f src/a.ts:1:f:2"]);
    });
});

describe("sites", () => {
    it("are names that refer to something, never names in strings, templates, comments or object keys", () => {
        const f = facts("src/b.ts", [
            'import { run } from "./a"',
            "// run(1)",
            'const label = "run(2)"',
            "const shown = `run(${label})`",
            "const options = { run: 1 }",
            "run(options.run)",
        ]);
        expect(f.sites.filter((s) => s.name === "run").map((s) => `${s.line} ${s.ref} ${s.form}`)).toEqual(["1 import import", "6 call bare", "6 value member"]);
    });
});
