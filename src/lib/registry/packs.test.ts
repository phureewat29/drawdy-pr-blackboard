import { describe, expect, it } from "@jest/globals";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { testFacts } from "../../test/parser.ts";
import { boardLinks } from "../../test/rules.ts";
import { grammarOf, languageOf, languageOfFence } from "./language.ts";
import { linkerOf, parseInputOf } from "../pipeline/linking.ts";
import { sha256 } from "../core/sha256.ts";
import { PACKS } from "./packs.ts";
import { LINKERS } from "../pipeline/linkers.ts";
import type { Linker, RulesLinker } from "../engine/pack.ts";
import { present } from "../../test/result.ts";
import { partition } from "../../vendor/es-toolkit.ts";

const NODE_MODULES = join(import.meta.dirname, "../../../node_modules");
const devDependencies: Record<string, string> = JSON.parse(readFileSync(join(import.meta.dirname, "../../../package.json"), "utf8")).devDependencies;
const grammars = PACKS.flatMap((p) => (p.grammars ?? []).map((g) => ({ pack: p, ...g })));

describe("the packs", () => {
    it("each have their own id, extensions and fence names", () => {
        const ids = PACKS.map((p) => p.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids).not.toContain("text");
        const extensions = PACKS.flatMap((p) => p.extensions);
        expect(new Set(extensions).size).toBe(extensions.length);
        const byExtension = PACKS.flatMap((p) => p.extensions.map((e) => [e, p.id]));
        expect(byExtension.map(([e]) => [e, languageOf(`a.${e}`)])).toEqual(byExtension);
        const byFence = PACKS.flatMap((p) => (p.fences ?? []).map((f) => [f, p.id]));
        expect(byFence.map(([f]) => [f, languageOfFence(f)])).toEqual(byFence);
    });

    it("each pin a grammar of their own extensions to an exact devDependency and its wasm's SHA-256", () => {
        const names = grammars.map((g) => g.name);
        expect(new Set(names).size).toBe(names.length);
        const parsed = grammars.flatMap((g) => g.extensions);
        expect(new Set(parsed).size).toBe(parsed.length);
        expect(grammars.map((g) => [g.name, g.extensions.every((e) => g.pack.extensions.includes(e))])).toEqual(grammars.map((g) => [g.name, true]));
        expect(grammars.map((g) => [g.package, devDependencies[g.package]])).toEqual(grammars.map((g) => [g.package, g.version]));
        expect(grammars.map((g) => [g.name, sha256(new Uint8Array(readFileSync(join(NODE_MODULES, g.package, g.file))))])).toEqual(grammars.map((g) => [g.name, g.sha256]));
    });

    it("name no language for a fence that names an object's own key", () => {
        expect(["constructor", "__proto__"].map(languageOfFence)).toEqual(["text", "text"]);
    });

    it("give line patterns whose name and owner groups exist", () => {
        // A pattern or nothing matches "", so its match holds a slot for each of the pattern's groups.
        const groupsOf = (re: RegExp) => present(new RegExp(`${re.source}|`).exec(""), `the empty match of ${re.source}`).length - 1;
        const patterns = PACKS.flatMap((p) => (p.lines?.patterns ?? []).map((pattern) => ({ id: p.id, pattern })));
        expect(patterns.map(({ id, pattern }) => [id, pattern.re.source, Math.max(pattern.group ?? 1, pattern.owner ?? 0) <= groupsOf(pattern.re)])).toEqual(patterns.map(({ id, pattern }) => [id, pattern.re.source, true]));
    });
});

describe("the linkers", () => {
    it("link as a board does, an own linker's files and a rule table's in one PR: each reference to the card of what it names", async () => {
        const files = {
            "web/app.ts": 'import { run } from "./util"\nrun()',
            "web/util.ts": "export function run() {}",
            "svc/__init__.py": "",
            "svc/app.py": "from svc.util import helper\nhelper()\n",
            "svc/util.py": "def helper():\n    pass\n",
        };
        expect(await boardLinks(files, ["web/app.ts", "svc/app.py"])).toEqual(["web/app.ts:1 import run()", "web/app.ts:2 call run()", "svc/app.py:2 call helper()", "svc/app.py:1 import helper()"]);
    });

    it("read every pack that has a grammar, one linker each, and only packs listed", () => {
        expect(PACKS.map((p) => [p.id, LINKERS.filter((l) => l.packs.includes(p)).length])).toEqual(PACKS.map((p) => [p.id, p.grammars ? 1 : 0]));
        expect(LINKERS.flatMap((l) => l.packs.filter((p) => !PACKS.includes(p)).map((p) => p.id))).toEqual([]);
    });

    it("query units with each grammar's own tags.scm, unchanged, or where the grammar ships none with a query of definition captures named @name", () => {
        const isRules = (l: Linker): l is RulesLinker => l.kind === "rules";
        const queries = LINKERS.filter(isRules).map((l) => {
            const g = present(l.packs[0].grammars?.[0], `${l.packs[0].id}'s grammar`);
            return { name: g.name, units: l.units, tags: join(NODE_MODULES, g.package, "queries/tags.scm") };
        });
        const [shipped, own] = partition(queries, (q) => existsSync(q.tags));
        expect(shipped.map((q) => [q.name, q.units])).toEqual(shipped.map((q) => [q.name, readFileSync(q.tags, "utf8")]));
        expect(own.map((q) => [q.name, /@definition\.\w+/.test(q.units) && /@name\b/.test(q.units)])).toEqual(own.map((q) => [q.name, true]));
    });

    it.each([
        ["go", null, null, "text"],
        ["c", null, null, "text"],
        ["py", null, null, "text"],
        ["scripts/go", null, null, "text"],
        ["pkg.go/main", null, null, "text"],
        ["notes/x.constructor", null, null, "text"],
        ["notes/x.__proto__", null, null, "text"],
        ["a.go", "go", "go", "go"],
        ["x.d.ts", "typescript", "ts", "ts"],
        ["Foo.test.ts", "typescript", "ts", "ts"],
        ["src/A.JAVA", "java", "java", "java"],
    ])("read %s by its file name's own extension, as its language does: a dotless name has none", (path, grammar, linker, language) => {
        expect([grammarOf(path), parseInputOf(path, "")?.grammar ?? null, linkerOf(path)?.packs[0].id ?? null, languageOf(path)]).toEqual([grammar, grammar, linker, language]);
    });

    it("leave a language with no linker to its line patterns: its files parse to nothing, so they make no link", async () => {
        expect([linkerOf("lib/a.rb"), await testFacts("lib/a.rb", "class A\n  def run\n    helper\n  end\nend\n")]).toEqual([undefined, null]);
        expect(linkerOf("src/a.py")).toBeDefined();
    });
});
