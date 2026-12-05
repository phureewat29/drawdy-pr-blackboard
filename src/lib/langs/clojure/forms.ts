/**
 * tree-sitter-clojure-orchard 0.2.8 puts a form's own forms in its `value` field. A `.cljc` file is read once per
 * platform, each reader conditional giving the branch the platform's features pick.
 */

import { extensionOf } from "../../core/paths.ts";
import { children, isComment, nodesWhere, textOf, type Flat } from "../../engine/syntax.ts";
import { perTree } from "../../core/memo.ts";

/** The host says which files hold a namespace. */
export type Platform = { key: string; features: ReadonlySet<string>; host: "clj" | "cljs" | "cljr" };

export type Sym = { ns: string | null; name: string };

/** Comments and `#_` aside; the root's are the file's top-level forms. */
export const valuesOf = (t: Flat, n: number): number[] => children(t, n).filter((c) => (n ? t.field[c] === "value" : t.named[c] && !isComment(t, c) && t.type[c] !== "dis_expr"));

/** A namespace part: a `namespace` field, or `::` written alone. */
const isNsPart = (t: Flat, c: number): boolean => t.field[c] === "namespace" || (t.field[c] !== "name" && t.type[c] === "::");

/** Metadata aside; `::k` has the namespace `::`. Null for a form that is no symbol or keyword. */
export const partsOf = (t: Flat, n: number): Sym | null => {
    if (t.type[n] !== "sym_lit" && t.type[n] !== "kwd_lit") return null;
    const kids = children(t, n);
    const name = kids.findLast((c) => t.field[c] === "name");
    if (name === undefined) return null;
    const ns = kids.findLast((c) => isNsPart(t, c));
    if (ns === undefined) return { ns: null, name: textOf(t, name) };
    return { ns: t.field[ns] === "namespace" ? textOf(t, ns) : "::", name: textOf(t, name) };
};

export const symOf = (t: Flat, n: number): Sym | null => (t.type[n] === "sym_lit" ? partsOf(t, n) : null);

const plain = (t: Flat, n: number | undefined, type: string): string | null => {
    const s = n !== undefined && t.type[n] === type ? partsOf(t, n) : null;
    return s && s.ns === null ? s.name : null;
};
/** A method or field (`.foo`, `.-foo`) or a constructor (`Foo.`): no var. */
export const isInterop = (name: string): boolean => name !== "." && name !== ".." && (name.startsWith(".") || name.endsWith("."));

export const plainName = (t: Flat, n: number | undefined) => plain(t, n, "sym_lit");
export const kwName = (t: Flat, n: number | undefined) => plain(t, n, "kwd_lit");

export const nameNode = (t: Flat, n: number): number => children(t, n).find((c) => t.field[c] === "name" && t.type[c] === "sym_name") ?? -1;

/** The branch of `#?(…)` a platform reads: the first whose feature it has, or `:default`; -1 for none. */
export const branchOf = (t: Flat, n: number, p: Platform): number => {
    const picks = (k: string | null) => k !== null && (p.features.has(k) || k === "default");
    return pairsOf(valuesOf(t, n)).find(([k]) => picks(kwName(t, k)))?.[1] ?? -1;
};

/** A form as a platform reads it: `#?(…)` gives its branch, `#?@(…)` its branch's forms in line. */
const spread = (t: Flat, p: Platform, c: number): number[] => {
    const type = t.type[c];
    if (type !== "read_cond_lit" && type !== "splicing_read_cond_lit") return [c];
    const b = branchOf(t, c, p);
    if (b < 0) return [];
    return type === "read_cond_lit" ? spread(t, p, b) : valuesOf(t, b).flatMap((x) => spread(t, p, x));
};

export const formsOf = (t: Flat, n: number, p: Platform): number[] => valuesOf(t, n).flatMap((c) => spread(t, p, c));

/** `k v k v …` as pairs; an odd last form makes none. */
export const pairsOf = <T>(vs: readonly T[]): (readonly [T, T])[] => vs.flatMap((k, i) => (i % 2 === 0 && i + 1 < vs.length ? [[k, vs[i + 1]] as const] : []));

const featuresOf = perTree(
    (t: Flat): Set<string> =>
        new Set(
            nodesWhere(t, (n) => t.type[n] === "read_cond_lit" || t.type[n] === "splicing_read_cond_lit").flatMap((n) =>
                valuesOf(t, n).flatMap((k, i) => {
                    const feature = i % 2 === 0 ? kwName(t, k) : null;
                    return feature === null ? [] : [feature];
                })
            )
        )
);

const platform = (key: string, host: Platform["host"], ...features: string[]): Platform => ({ key, features: new Set(features), host });

/** Also defines the macros ClojureScript code uses. */
export const CLJ = platform("clj", "clj", "clj");
const CLJS = platform("cljs", "cljs", "cljs");

const hostsOf = (ext: string): Platform[] => {
    if (ext === "cljs") return [CLJS];
    return ext === "cljc" ? [CLJ, CLJS] : [CLJ];
};

/** ClojureCLR's where a `.cljc` file names `:cljr`; each host also with any other feature the conditionals name (babashka's `:bb`, a build's own), since a build may read it so. */
const platformOf = (f: string, ext: string, base: readonly Platform[]): Platform[] => {
    if (f === "cljr") return ext === "cljc" ? [platform(f, f, f)] : [];
    if (f === "clj" || f === "cljs" || f === "default") return [];
    return base.map((b) => platform(`${b.key}+${f}`, b.host, ...b.features, f));
};

export const platformsOf = (path: string, t: Flat): Platform[] => {
    const ext = extensionOf(path);
    const base = hostsOf(ext);
    return [...base, ...[...featuresOf(t)].flatMap((f) => platformOf(f, ext, base))];
};

/** Without the extension: `a.b-c` is `a/b_c`. */
export const nsPath = (ns: string): string => ns.replace(/-/g, "_").replace(/\./g, "/");

/** `src/` for `src/a/b_c.clj` of `a.b-c`; null when the path doesn't end with the namespace's. */
export const rootOf = (path: string, ns: string): string | null => {
    const tail = nsPath(ns);
    const bare = path.slice(0, path.lastIndexOf("."));
    if (bare === tail) return "";
    return bare.endsWith(`/${tail}`) ? bare.slice(0, bare.length - tail.length) : null;
};

/** A test root also finds the main one beside it (`test/` and `src/`, `src/test/clojure/` and `src/main/clojure/`); other roots belong to builds whose classpath the files don't show. */
export const rootsFrom = (root: string): string[] => {
    const maven = /^(.*\/)?src\/test\/([^/]+\/)$/.exec(root);
    if (maven) return [root, `${maven[1] ?? ""}src/main/${maven[2]}`];
    const test = /^(.*\/)?test\/((?:[^/]+\/)?)$/.exec(root);
    return test ? [root, `${test[1] ?? ""}src/${test[2]}`] : [root];
};

/** The first found wins: Clojure's `.clj` before `.cljc`. */
export const extensionsOf = (p: Platform): string[] => {
    if (p.host !== "clj") return [p.host, "cljc"];
    return p.features.has("bb") ? ["bb", "clj", "cljc"] : ["clj", "cljc"];
};
