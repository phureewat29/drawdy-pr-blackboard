/** Only namespaces that share their first segment with a changed file's are looked for: the others are libraries. */

import type { RulesFile } from "../../engine/rule-table.ts";
import type { ModuleContext } from "../../engine/pack.ts";
import { getOrMake } from "../../core/maps.ts";
import { textOf, type Flat } from "../../engine/syntax.ts";
import { perTree } from "../../core/memo.ts";
import { firstPart } from "../../core/text.ts";
import { memoize, uniq } from "../../../vendor/es-toolkit.ts";
import { CORE_NS } from "./core.ts";
import { CLJ, platformsOf, rootOf, type Platform } from "./forms.ts";
import { libraryOf, readOutline, type Outline } from "./outline.ts";
import { asksMacros, heldIn, nsPaths } from "./sources.ts";

/** `a.b` of `a.b/f`. */
const wholeNames = perTree((t: Flat) => new Set(Array.from({ length: t.count }, (_, n) => (t.type[n] === "sym_ns" ? textOf(t, n) : "")).filter((x) => x.includes("."))));

const outlinesOf = memoize((_: RulesFile) => new Map<string, Outline>(), { cache: new WeakMap() });
const outlineOf = (f: RulesFile, p: Platform): Outline => getOrMake(outlinesOf(f), p.key, () => readOutline(f, p));

export const clojureWants = (files: readonly RulesFile[], ctx: ModuleContext, changed: (path: string) => boolean): string[] => {
    const byPath = new Map(files.map((f) => [f.path, f]));
    const exists = (path: string): boolean | undefined => (byPath.has(path) ? true : ctx.exists(path));
    const mine = files.filter((f) => changed(f.path));
    const prefixes = new Set(mine.flatMap((f) => platformsOf(f.path, f.flat).flatMap((p) => outlineOf(f, p).ns ?? [])).map((ns) => firstPart(ns.name)));
    const paths = mine.flatMap((f) =>
        platformsOf(f.path, f.flat).flatMap((p) => {
            const ns = outlineOf(f, p).ns;
            const root = ns ? rootOf(f.path, ns.name) : null;
            if (!ns || root === null) return [];
            // Each namespace the `ns` form names, and each `a.b/f` written whole.
            return uniq([...ns.requires, ...[...wholeNames(f.flat)].filter((x) => !ns.aliases.has(x))])
                .filter((name) => prefixes.has(firstPart(name)) && !CORE_NS.has(name) && !libraryOf(name))
                .flatMap((name) => {
                    const found = nsPaths(name, root, p, exists);
                    const macros = asksMacros(p, name, outlineOf(f, p), heldIn(found, byPath), (g) => outlineOf(g, p));
                    return [...found, ...(macros ? nsPaths(name, root, CLJ, exists) : [])];
                });
        })
    );
    return uniq(paths.filter((path) => !byPath.has(path) && ctx.exists(path) === undefined));
};
