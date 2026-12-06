/**
 * The layering in docs/development.md, checked on the source: the folder order inside lib and the driver, what
 * reaches the parser and the panel bundles, and the functional core's rules (no module state, no effects in lib).
 */

import { describe, expect, test } from "@jest/globals";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { uniq } from "../vendor/es-toolkit.ts";

const SRC = join(process.cwd(), "src");

type Import = { path: string; runtime: boolean };
type Module = { path: string; source: ts.SourceFile; imports: Import[] };

const tsFiles = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return tsFiles(path);
        return entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts") ? [path] : [];
    });

const isTestCode = (path: string) => path.endsWith(".test.ts") || path.startsWith("test/");
const isGenerated = (path: string) => path.startsWith("vendor/") || path.endsWith("/script.ts");

/** The compiler gives a node's children only through a callback. */
const childrenOf = (node: ts.Node): ts.Node[] => {
    const children: ts.Node[] = [];
    ts.forEachChild(node, (child) => void children.push(child));
    return children;
};

/** A node and all under it, parents first, without the subtrees `skipped` names. */
const nodesIn = (node: ts.Node, skipped: (node: ts.Node) => boolean = () => false): ts.Node[] =>
    skipped(node) ? [] : [node, ...childrenOf(node).flatMap((child) => nodesIn(child, skipped))];

const allTypes = (elements: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>) =>
    elements.length > 0 && elements.every((e) => e.isTypeOnly);

const isRuntimeImport = (node: ts.ImportDeclaration): boolean => {
    const clause = node.importClause;
    if (!clause) return true;
    if (clause.isTypeOnly) return false;
    const named = clause.namedBindings;
    return Boolean(clause.name) || !named || !ts.isNamedImports(named) || !allTypes(named.elements);
};

const isRuntimeExport = (node: ts.ExportDeclaration): boolean =>
    !node.isTypeOnly && !(node.exportClause && ts.isNamedExports(node.exportClause) && allTypes(node.exportClause.elements));

/** What a node imports and whether the import survives to run time; null for any other node. */
const importedBy = (node: ts.Node): { from: ts.Expression | undefined; runtime: boolean } | null => {
    if (ts.isImportDeclaration(node)) return { from: node.moduleSpecifier, runtime: isRuntimeImport(node) };
    if (ts.isExportDeclaration(node)) return { from: node.moduleSpecifier, runtime: isRuntimeExport(node) };
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) return { from: node.arguments[0], runtime: true };
    return null;
};

const importsOf = (path: string, source: ts.SourceFile): Import[] =>
    nodesIn(source).flatMap((node) => {
        const found = importedBy(node);
        return found?.from && ts.isStringLiteral(found.from) && found.from.text.startsWith(".")
            ? [{ path: relative(SRC, resolve(dirname(join(SRC, path)), found.from.text)), runtime: found.runtime }]
            : [];
    });

const modules: Module[] = tsFiles(SRC)
    .map((file) => relative(SRC, file))
    .filter((path) => !isTestCode(path))
    .map((path) => {
        const source = ts.createSourceFile(path, readFileSync(join(SRC, path), "utf8"), ts.ScriptTarget.Latest, true);
        return { path, source, imports: importsOf(path, source) };
    });
const byPath = new Map(modules.map((m) => [m.path, m]));

const runtimeImportsOf = (path: string): string[] => (byPath.get(path)?.imports ?? []).filter((i) => i.runtime).map((i) => i.path);

const edges = (from: (path: string) => boolean, runtimeOnly: boolean) =>
    modules.filter((m) => from(m.path)).flatMap((m) => m.imports.filter((i) => !runtimeOnly || i.runtime).map((i) => `${m.path} -> ${i.path}`));

/** Every module a bundle built from `entry` carries. */
const reach = (entry: string, seen: ReadonlySet<string> = new Set()): ReadonlySet<string> =>
    seen.has(entry) ? seen : runtimeImportsOf(entry).reduce<ReadonlySet<string>>((known, path) => reach(path, known), new Set([...seen, entry]));

type Walked = { done: ReadonlySet<string>; cycles: readonly string[] };

/** Depth first along run-time imports: a module met again while still on `stack` closes a cycle. */
const walked = (state: Walked, path: string, stack: readonly string[]): Walked => {
    if (state.done.has(path) || !byPath.has(path)) return state;
    const at = stack.indexOf(path);
    if (at >= 0) return { ...state, cycles: [...state.cycles, [...stack.slice(at), path].join(" -> ")] };
    const after = runtimeImportsOf(path).reduce((known, next) => walked(known, next, [...stack, path]), state);
    return { done: new Set([...after.done, path]), cycles: after.cycles };
};

const packOf = (path: string): string | null => /^lib\/langs\/([^/]+)\//.exec(path)?.[1] ?? null;
const under = (...prefixes: string[]) => (path: string) => prefixes.some((p) => path === p || path.startsWith(p));

/** Each folder imports only itself and the folders before it. */
const LIB = ["core", "github", "engine", "langs", "registry", "render", "board", "pipeline"];
/** The same rule; the files at the driver's root, which wire the rest together, come last. */
const DRIVER = ["report", "host", "parser", "github", "board", "panel", "tasks"];

/** The folder a file sits in under `root`; null for a file at the root itself. */
const folderOf = (root: string, path: string): string | null => {
    const [folder = "", ...rest] = path.slice(root.length).split("/");
    return rest.length > 0 ? folder : null;
};

const placeIn = (root: string, order: readonly string[]) => (path: string): number => {
    const folder = folderOf(root, path);
    return folder === null ? order.length : order.indexOf(folder);
};

/** Files under `root` in no folder of `order`; a file at the root counts unless `rootFiles` allows it. */
const misplaced = (root: string, order: readonly string[], rootFiles: boolean): string[] =>
    modules
        .map((m) => m.path)
        .filter(under(root))
        .filter((path) => (folderOf(root, path) === null ? !rootFiles : placeIn(root, order)(path) < 0));

const importsOfLaterFolders = (root: string, order: readonly string[]): string[] => {
    const place = placeIn(root, order);
    return modules
        .filter((m) => m.path.startsWith(root))
        .flatMap((m) => m.imports.filter((i) => i.path.startsWith(root) && place(i.path) > place(m.path)).map((i) => `${m.path} -> ${i.path}`));
};

const isMemberName = (node: ts.Identifier) =>
    (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) ||
    ((ts.isPropertyAssignment(node.parent) || ts.isPropertySignature(node.parent) || ts.isMethodDeclaration(node.parent)) && node.parent.name === node);

const EFFECTS = new Set(["fetch", "document", "window", "localStorage", "sessionStorage", "navigator", "setTimeout", "setInterval", "requestAnimationFrame", "postMessage", "performance"]);

/** Read all's script runs in the reader's page, not in lib: its text is what lib builds. */
const isPageScript = (node: ts.Node): boolean =>
    (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) && node.name !== undefined && ts.isIdentifier(node.name) && node.name.text === "readAllScript";

const effectOf = (node: ts.Node, source: ts.SourceFile): string | null => {
    if (ts.isIdentifier(node) && EFFECTS.has(node.text) && !isMemberName(node)) return node.text;
    if (ts.isPropertyAccessExpression(node) && node.getText(source) === "Date.now") return "Date.now";
    if (ts.isNewExpression(node) && node.expression.getText(source) === "Date" && !node.arguments?.length) return "new Date()";
    return null;
};

/** The clock and global effects a module reaches for by name, less the names it declares itself (a parameter called `fetch`). */
const effectsIn = (m: Module): string[] => {
    const nodes = nodesIn(m.source, (node) => ts.isTypeNode(node) || isPageScript(node));
    const declared = new Set(nodes.flatMap((node) => ((ts.isParameter(node) || ts.isVariableDeclaration(node)) && ts.isIdentifier(node.name) ? [node.name.text] : [])));
    const used = nodes.flatMap((node) => effectOf(node, m.source) ?? []);
    return uniq(used.filter((name) => !declared.has(name))).map((name) => `${m.path}: ${name}`);
};

describe("layers", () => {
    test("lib's folders import only the ones before them: core, github, engine, langs, registry, render, board, pipeline", () => {
        expect(misplaced("lib/", LIB, false)).toEqual([]);
        expect(importsOfLaterFolders("lib/", LIB)).toEqual([]);
    });

    test("the driver's folders import only the ones before them: report, host, parser, github, board, panel, tasks, then its root", () => {
        expect(misplaced("driver/", DRIVER, true)).toEqual([]);
        expect(importsOfLaterFolders("driver/", DRIVER)).toEqual([]);
    });

    test("lib imports nothing from the driver, the panel, the worker or the protocol", () => {
        expect(edges(under("lib/"), false).filter((e) => /-> (driver|webview|worker|shared)\//.test(e))).toEqual([]);
    });

    test("a language pack imports no other pack, except C++ building on C through c/family.ts", () => {
        const crossing = modules.flatMap((m) => {
            const pack = packOf(m.path);
            return m.imports
                .filter((i) => pack && packOf(i.path) && packOf(i.path) !== pack && !(pack === "cpp" && i.path === "lib/langs/c/family.ts"))
                .map((i) => `${m.path} -> ${i.path}`);
        });
        expect(crossing).toEqual([]);
    });

    test("the protocol is the only shared module", () => {
        expect(modules.map((m) => m.path).filter(under("shared/"))).toEqual(["shared/protocol.ts"]);
    });

    test("the panel imports only the protocol and lib; the driver takes only its page from the panel", () => {
        expect(edges(under("webview/"), false).filter((e) => /-> (driver|worker)\//.test(e))).toEqual([]);
        expect(edges(under("driver/", "index.ts"), true).filter((e) => /-> webview\//.test(e) && !e.endsWith("-> webview/page.ts"))).toEqual([]);
    });

    test("no runtime import cycles", () => {
        const start: Walked = { done: new Set(), cycles: [] };
        expect(modules.reduce((state, m) => walked(state, m.path, []), start).cycles).toEqual([]);
    });
});

describe("bundles", () => {
    test("the driver loads a language pack's entry and nothing behind it: the parser, the rule engine, the linkers and the pipeline run in the parser worker", () => {
        const parsing = under("vendor/web-tree-sitter.ts", "lib/engine/syntax.ts", "lib/engine/rule-", "lib/pipeline/");
        const behindAnEntry = (path: string) => packOf(path) !== null && !path.endsWith("/index.ts");
        expect([...reach("index.ts")].filter((path) => parsing(path) || behindAnEntry(path))).toEqual([]);
    });

    test("the panel bundle carries no zod and no language pack", () => {
        expect([...reach("webview/main.ts")].filter(under("vendor/zod.ts", "lib/langs/", "driver/"))).toEqual([]);
    });

    // zod is 25 KB a copy, and the worker's script rides inside the driver's bundle, which has its own.
    test("the parser worker carries no zod, no driver code and no panel code", () => {
        expect([...reach("worker/main.ts")].filter(under("vendor/zod.ts", "driver/", "webview/"))).toEqual([]);
    });
});

describe("functional core", () => {
    const own = modules.filter((m) => !isGenerated(m.path));

    // The host calls activate, then onEvent: the entry point holds the one runtime between them.
    test("module-level state is constant: no top-level let or var outside the entry point", () => {
        const mutable = own
            .filter((m) => m.path !== "index.ts")
            .flatMap((m) =>
                m.source.statements
                    .filter((s): s is ts.VariableStatement => ts.isVariableStatement(s) && !(s.declarationList.flags & ts.NodeFlags.Const))
                    .map((s) => `${m.path}: ${s.getText(m.source).split("\n")[0]}`),
            );
        expect(mutable).toEqual([]);
    });

    test("lib reads no clock and touches no global effect; it takes them as parameters", () => {
        expect(own.filter((m) => m.path.startsWith("lib/")).flatMap(effectsIn)).toEqual([]);
    });
});
