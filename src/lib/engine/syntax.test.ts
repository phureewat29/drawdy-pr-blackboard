import { describe, expect, it } from "@jest/globals";
import { suiteSyntax } from "../../test/suite-syntax.ts";
import { PACKS } from "../registry/packs.ts";
import { grammarOf } from "../registry/language.ts";
import { afterSubtree, ancestorOfType, children, hasToken, inError, isComment, namedChildren, nextSibling, prevSibling, tokenOf, type Flat } from "./syntax.ts";
import { invariant, range } from "../../vendor/es-toolkit.ts";

const syntax = suiteSyntax();

const parsed = (path: string, text: string): Flat => {
    const tree = syntax().parse(path, text);
    invariant(tree, `${path} didn't parse`);
    return tree;
};

describe("grammarOf", () => {
    it("reads each grammar's extensions, and nothing else", () => {
        expect(["a.ts", "a.mts", "a.cts", "a.d.ts", "a.tsx", "a.js", "a.jsx", "a.mjs", "a.cjs", "a.py", "a.go", "a.rs", "A.java", "a.vue", "a.rb", "a.pyi", "a.kt", "a.scala"].map(grammarOf)).toEqual([
            "typescript", "typescript", "typescript", "typescript", "tsx", "javascript", "javascript", "javascript", "javascript", "python", "go", "rust", "java", null, null, null, "kotlin", "scala",
        ]);
        expect(["a.c", "a.h", "a.cc", "a.cpp", "a.hpp", "a.m", "a.hs", "build.gradle.kts"].map(grammarOf)).toEqual(["c", "cpp", "cpp", "cpp", "cpp", null, "haskell", null]);
    });
});

describe("the parser", () => {
    it("parses a file into a flat tree with its lines", () => {
        const ts = parsed("a.ts", "export const a: number = 1\nfunction b() {}\n");
        expect(ts.type[0]).toBe("program");
        expect(ts.lineStarts).toEqual([0, 27, 43]);
        expect(parsed("a.js", "module.exports = { a() {} }\n").errors).toBe(0);
    });

    it("loads every pinned grammar from its bytes and parses a declaration in each without an error", () => {
        const samples: Record<string, [path: string, text: string]> = {
            typescript: ["a.ts", "export const a: number = 1\n"],
            tsx: ["a.tsx", "export const A = () => <div>{1}</div>\n"],
            javascript: ["a.js", "function a() {}\n"],
            python: ["a.py", "def a(): pass\n"],
            go: ["a.go", "package a\nfunc A() {}\n"],
            rust: ["a.rs", "fn a() {}\n"],
            java: ["A.java", "class A { void a() {} }\n"],
            clojure: ["a.clj", "(defn a [] 1)\n"],
            elixir: ["a.ex", "defmodule A do\n  def a, do: 1\nend\n"],
            kotlin: ["a.kt", "fun a() = 1\n"],
            php: ["a.php", "<?php\nfunction a() { return 1; }\n"],
            c_sharp: ["A.cs", "class A { void B() {} }\n"],
            c: ["a.c", "int a(void) { return 1; }\n"],
            cpp: ["a.cpp", "int a() { return 1; }\n"],
            scala: ["a.scala", "object A { def a = 1 }\n"],
            haskell: ["a.hs", "a :: Int\na = 1\n"],
        };
        const pinned = PACKS.flatMap((p) => p.grammars ?? []).map((g) => g.name);
        expect(Object.keys(samples).sort()).toEqual([...pinned].sort());
        const read = Object.entries(samples).map(([grammar, [path, text]]) => [grammar, grammarOf(path), syntax().parse(path, text)?.errors]);
        expect(read).toEqual(Object.keys(samples).map((grammar) => [grammar, grammar, 0]));
    });

    it("carries what a grammar's own tags.scm defines, and none of what it references", () => {
        const defined = (t: Flat) => {
            invariant(t.tags, "no definition tags");
            return t.tags.map((c) => `${c.capture} ${t.type[c.node]}`);
        };
        const py = parsed("a.py", "X = 1\n\nclass A:\n    def run(self):\n        return helper()\n\ndef helper():\n    pass\n");
        expect(defined(py)).toEqual(["definition.constant assignment", "definition.class class_definition", "definition.function function_definition", "definition.function function_definition"]);
        const go = parsed("a.go", "package a\n\ntype S struct{}\n\nfunc (s *S) Run() { helper() }\n\nfunc helper() {}\n");
        expect(defined(go)).toEqual(["definition.type type_spec", "definition.method method_declaration", "definition.function function_declaration"]);
        const rs = parsed("a.rs", "struct S;\nimpl S {\n    fn run(&self) { helper(); }\n}\nfn helper() {}\n");
        expect(defined(rs)).toEqual(["definition.class struct_item", "definition.method function_item", "definition.function function_item", "definition.function function_item"]);
        const java = parsed("A.java", "class A {\n    A() {}\n    void run() { helper(); }\n    interface I {}\n    enum E { X }\n}\n");
        expect(defined(java)).toEqual(["definition.class class_declaration", "definition.method method_declaration", "definition.interface interface_declaration"]);
        expect(parsed("a.ts", "function a() {}\n").tags).toBeUndefined();
    });

    it("reads a generic call signature after a member with no semicolon, as hono writes it", () => {
        const text = "export interface Store {\n  get: Getter\n  <K extends string>(key: K): number\n  set: Setter\n}\n";
        expect(parsed("types.ts", text).errors).toBe(0);
    });

    it("leaves a Flow file, or one with too many errors, to the line patterns", () => {
        expect(syntax().parse("a.js", "/**\n * @flow strict\n */\nexport function a(x: number): number { return x }\n")).toBeNull();
        expect(syntax().parse("a.js", "// x @flow\nconst a = 1\n")).toBeNull();
        expect(syntax().parse("a.js", "const a = 1\n// the word @flow later is no pragma\n")).not.toBeNull();
        expect(syntax().parse("a.ts", "const a = 1\n".repeat(20) + "function ((( {{{ ]]] )))\n")).toBeNull();
    });
});

/** Ids in tree order, as the parser numbers them. */
type Shape = [type: string, ...children: Shape[]];
const treeOf = (shape: Shape): Flat => {
    const type: string[] = [];
    const parent: number[] = [];
    const first: number[] = [];
    const next: number[] = [];
    const prev: number[] = [];
    const add = ([ty, ...kids]: Shape, p: number): number => {
        const id = type.push(ty) - 1;
        parent.push(p);
        first.push(-1);
        next.push(-1);
        prev.push(-1);
        kids.reduce((before, kid) => {
            const c = add(kid, id);
            if (before < 0) first[id] = c;
            else next[before] = c;
            prev[c] = before;
            return c;
        }, -1);
        return id;
    };
    add(shape, -1);
    const count = type.length;
    return { text: "", count, type, field: type.map(() => ""), named: new Uint8Array(count).fill(1), start: new Uint32Array(count), end: new Uint32Array(count), parent: Int32Array.from(parent), first: Int32Array.from(first), next: Int32Array.from(next), prev: Int32Array.from(prev), lineStarts: [0], errors: 0 };
};

describe("walking a tree", () => {
    // 0 program, 1 function, 2 ERROR, 3 block, 4 identifier, 5 identifier, 6 class, 7 body, 8 function, 9 identifier
    const t = treeOf(["program", ["function", ["ERROR", ["block", ["identifier"]]], ["identifier"]], ["class", ["body", ["function", ["identifier"]]]]]);
    const FUNCTION = new Set(["function"]);

    it("finds the nearest node above of a type, never the node itself", () => {
        expect([ancestorOfType(t, 4, FUNCTION), ancestorOfType(t, 9, new Set(["function", "class"])), ancestorOfType(t, 8, FUNCTION), ancestorOfType(t, 0, FUNCTION)]).toEqual([1, 8, -1, -1]);
    });

    it("tells a node inside an ERROR node, not the ERROR node itself or one beside it", () => {
        expect([4, 3, 2, 5, 9].map((n) => inError(t, n))).toEqual([true, true, false, false, false]);
    });

    it("ends a subtree at the next node in tree order, or the node count", () => {
        expect([0, 1, 2, 4, 5, 6, 9].map((n) => afterSubtree(t, n))).toEqual([10, 6, 5, 5, 6, 10, 10]);
    });

    it.each([
        ["a.ts", "export class A {\n  run(x: number) { return [x, { y: x }].map((z) => z) }\n}\nconst b = `${1}`\n"],
        ["A.java", "class A {\n  int f(int x) { if (x > 0) { return g(x); } return 0; }\n}\n"],
        ["a.php", "<?php\nfunction a($x) { return array_map(fn($y) => $y + $x, [1, 2]); }\n"],
        ["a.py", "class A:\n    def f(self):\n        return [x for x in range(3) if x]\n"],
    ])("ends every subtree of %s past its last descendant", (path, text) => {
        const tree = parsed(path, text);
        const ids = range(tree.count);
        // Whether `n` is `m` or a node above it, read up the parents: a test's tree is shallow.
        const holds = (n: number, m: number): boolean => m >= 0 && (m === n || holds(n, tree.parent[m]));
        expect(ids.map((n) => afterSubtree(tree, n))).toEqual(ids.map((n) => Math.max(...ids.filter((m) => holds(n, m))) + 1));
    });

    it.each([
        ["a.ts", "class A { f(x: number) { return [x, (y) => y] } }\n// c\n"],
        ["a.go", "package a\nfunc f() { g(1, 2) }\n"],
    ])("gives each node of %s the sibling before it, as a walk over its parent's children finds it", (path, text) => {
        const tree = parsed(path, text);
        const ids = range(tree.count);
        const before = (n: number) => (tree.parent[n] < 0 ? -1 : (children(tree, tree.parent[n])[children(tree, tree.parent[n]).indexOf(n) - 1] ?? -1));
        expect(ids.map((n) => prevSibling(tree, n))).toEqual(ids.map(before));
    });

    it("gives no sibling before no node", () => {
        expect(prevSibling(t, -1)).toBe(-1);
    });

    it.each([
        ["A.java", "class A { void f() { g(a, // why\n b /* and */); } }\n", "argument_list", ["identifier", "identifier"]],
        ["a.kt", "fun f() = g(a, // why\n b /* and */)\n", "value_arguments", ["value_argument", "value_argument"]],
        ["a.py", "g(a, # why\n  b)\n", "argument_list", ["identifier", "identifier"]],
        ["a.rs", "fn f() { g(a, // why\n b /* and */); }\n", "arguments", ["identifier", "identifier"]],
        ["a.js", "g(a, // why\n<!-- old\n b /* and */);\n", "arguments", ["identifier", "identifier"]],
        ["a.ts", "g(a,\n<!-- old\n b);\n", "arguments", ["identifier", "identifier"]],
    ])("gives %s's named children, comments aside", (path, text, list, types) => {
        const tree = parsed(path, text);
        const n = tree.type.indexOf(list);
        expect(namedChildren(tree, n).map((c) => tree.type[c])).toEqual(types);
    });

    it.each([
        ["A.java", "class A { void f() {} } // a\n/* b */\n", ["line_comment", "block_comment"]],
        ["a.kt", "fun f() = 1 // a\n/* b */\n", ["line_comment", "block_comment"]],
        ["a.rs", "/// a\nfn f() {} /* b */\n", ["line_comment", "block_comment"]],
        ["a.scala", "object A // a\n/* b */\n", ["comment", "block_comment"]],
        ["a.js", "f(); // a\n<!-- b\n", ["comment", "html_comment"]],
        ["a.hs", "-- a\n-- | b\nf = 1\n", ["comment"]],
    ])("tells %s's comments from its code, and no node inside one", (path, text, types) => {
        const tree = parsed(path, text);
        const comments = Array.from({ length: tree.count }, (_, n) => n).filter((n) => isComment(tree, n));
        expect(comments.map((n) => tree.type[n])).toEqual(types);
        expect(comments.every((n) => !isComment(tree, tree.parent[n]))).toBe(true);
    });

    it("finds a node's keyword or punctuation child, never a named one", () => {
        const tree = parsed("a.ts", "export default class A {}\n");
        const exported = tree.type.indexOf("export_statement");
        expect(tree.type[tokenOf(tree, exported, "default")]).toBe("default");
        expect([tokenOf(tree, exported, "class"), tokenOf(tree, exported, "class_declaration")]).toEqual([-1, -1]);
        expect([hasToken(tree, exported, "export"), hasToken(tree, exported, "import")]).toEqual([true, false]);
    });

    it("finds the next sibling that a test doesn't skip", () => {
        const tree = parsed("a.py", "a = 1  # one\n# two\nb = 2\n");
        const [first, , , second] = Array.from({ length: tree.count }, (_, n) => n).filter((n) => tree.parent[n] === 0);
        expect(nextSibling(tree, first, (x) => isComment(tree, x))).toBe(second);
        expect(tree.type[nextSibling(tree, first, () => false)]).toBe("comment");
        expect(nextSibling(tree, second, () => false)).toBe(-1);
        expect(nextSibling(tree, first, () => true)).toBe(-1);
    });
});
