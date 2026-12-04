import { describe, expect, it } from "@jest/globals";
import { addedHunks, parsePatch } from "../board/diff.ts";
import { lineChanges } from "../board/review/changes.ts";
import { honoFixture } from "../../test/fixture.ts";
import { present } from "../../test/result.ts";

const hono = honoFixture();
const head = (path: string): string[] => present(hono.raw.get(path), path).split("\n");
const patchOf = (path: string) => parsePatch(present(hono.files.find((f) => f.path === path)?.patch, `${path}'s patch`));
const symbolsOf = (lines: readonly string[], lang: string) => lineChanges("a", lang, lines, addedHunks(lines.join("\n"))).symbols;
const declared = (lines: readonly string[], lang: string, name: string) => present(symbolsOf(lines, lang).find((d) => d.name === name), name);

describe("declarations", () => {
    it("finds methods, private ones included, inside a class whose header spans lines", () => {
        const names = symbolsOf(head("src/hono-base.ts"), "ts").map((d) => `${d.kind}:${d.name}`);
        expect(names).toEqual(expect.arrayContaining(["class:Hono", "method:#handleError", "method:#dispatch", "method:onError"]));
    });

    it("ends a declaration where the code returns to its indentation, through a multi-line signature", () => {
        const dispatch = declared(head("src/hono-base.ts"), "ts", "#dispatch");
        expect([dispatch.start, dispatch.end]).toEqual([411, 471]);
    });

    it("takes no `type X,` inside a multi-line import for a declaration", () => {
        const lines = ["import {", "  type Options,", "  parse,", '} from "./parse"', "type Mode = 1"];
        expect(symbolsOf(lines, "ts").map((d) => d.name)).toEqual(["Mode"]);
    });

    it("finds a class field typed as a function across lines, but not a field that only has that type", () => {
        const fetch = declared(head("src/hono-base.ts"), "ts", "fetch");
        expect([fetch.kind, fetch.start, fetch.end]).toEqual(["method", 484, 490]);
        const typed = ["class A {", "  handler: (", "    a: string", "  ) => void", "  run() {", "    return 1", "  }", "}"];
        expect(symbolsOf(typed, "ts").map((d) => d.name)).toEqual(["A", "run"]);
    });

    it("treats # as a comment only where the language does", () => {
        const py = ["class A:", "    # note", "    def run(self):", "        return 1", "", "def helper():", "    pass"];
        expect(symbolsOf(py, "py").map((d) => `${d.kind}:${d.name}:${d.start}-${d.end}`)).toEqual(["class:A:1-4", "method:run:3-4", "function:helper:6-7"]);
    });

    it("keeps helpers nested in a function inside it", () => {
        const names = symbolsOf(head("src/compose.ts"), "ts").map((d) => d.name);
        expect(names).toContain("compose");
        expect(names).not.toContain("dispatch");
    });
});

describe("Rust declarations", () => {
    const rs = [
        "pub struct Request {",
        "    id: u32,",
        "}",
        "",
        "impl Request {",
        "    pub fn new(id: u32) -> Self {",
        "        Self { id }",
        "    }",
        "",
        "    fn then(&self) -> u32 {",
        "        self.id",
        "    }",
        "}",
        "",
        "impl Drop for crate::dns::Lookup {",
        "    fn drop(&mut self) {}",
        "}",
        "",
        "fn helper() {}",
    ];

    it("take `fn new`, a constructor, and name a method with its type: two cards called `then()` would read the same", () => {
        const fns = symbolsOf(rs, "rs").filter((d) => d.kind === "function" || d.kind === "method");
        expect(fns.map((d) => d.cardName)).toEqual(["Request::new()", "Request::then()", "Lookup::drop()", "helper()"]);
    });

    it("leave other languages' names as they were: a statement in a class is no method, and a method is named alone", () => {
        const ts = ["class A {", "  if (ready) {", "    go()", "  }", "  run() {", "    return 1", "  }", "}"];
        expect(symbolsOf(ts, "ts").map((d) => d.cardName)).toEqual(["class A", "run()"]);
    });
});

describe("Python and Go declarations a parser can't read", () => {
    it("take `def new` and `def delete`, and name a method with its class", () => {
        const py = ["class Store:", "    def new(self):", "        pass", "", "    def delete(self, key):", "        pass", "", "def delete(key):", "    pass"];
        expect(symbolsOf(py, "py").map((d) => d.cardName)).toEqual(["class Store", "Store.new()", "Store.delete()", "delete()"]);
    });

    it("name a Go method with its receiver's type, and run a function past a label at column 0", () => {
        const go = ["func (s *Server[T]) Start() error {", "loop:", "\tfor {", "\t\tbreak loop", "\t}", "\treturn nil", "}", "", "func main() {}"];
        expect(symbolsOf(go, "go").map((d) => `${d.cardName} ${d.start}-${d.end}`)).toEqual(["Server.Start() 1-7", "main() 9-9"]);
    });
});

describe("lineChanges", () => {
    it("names what a diff changed, and gives a doc comment to the declaration below it", () => {
        const { symbols, loose } = lineChanges("src/hono-base.ts", "ts", head("src/hono-base.ts"), patchOf("src/hono-base.ts"));
        expect(symbols.map((s) => `${s.cardName} ${s.status} ${s.from}-${s.to}`)).toEqual([
            "onError() changed 260-261",
            "#handleError() changed 406-408",
            "#dispatch() changed 451-451",
        ]);
        expect(loose).toEqual([{ path: "src/hono-base.ts", from: 7, to: 7, add: 1, del: 1 }]);
    });

    it("marks a declaration whose first line is added as new", () => {
        const { symbols } = lineChanges("src/compose.ts", "ts", head("src/compose.ts"), patchOf("src/compose.ts"));
        expect(symbols.map((s) => `${s.cardName} ${s.status} +${s.add} −${s.del}`)).toEqual(["toError() new +3 −0", "compose() changed +4 −3"]);
    });
});
