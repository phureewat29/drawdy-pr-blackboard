import { lookup } from "../../core/maps.ts";
import { textOf, type Flat } from "../../engine/syntax.ts";
import { formsOf, kwName, nameNode, pairsOf, plainName, type Platform } from "./forms.ts";

/** `node`: the token naming the var in the `ns` form, or -1. */
type Referred = { ns: string; name: string; node: number; macro: boolean };

/** A namespace referred whole (`:refer :all`, `:use`). */
type ReferAll = { ns: string; exclude: Set<string>; rename: Map<string, string> };

export type NsInfo = {
    name: string;
    /** A string library (`["react" :as r]`) gets its string. */
    aliases: Map<string, string>;
    /** `:as-alias`'s, which name keywords only. */
    keywordAliases: Set<string>;
    /** By the name they go by here. */
    refers: Map<string, Referred>;
    referAll: ReferAll[];
    /** ClojureScript: the namespaces whose macros an alias reaches (`:include-macros`, `:refer-macros`, `:require-macros`). */
    macros: Set<string>;
    /** `:refer-clojure`'s; `only` null keeps all. */
    core: { exclude: Set<string>; only: Set<string> | null; rename: Map<string, string> };
    requires: string[];
    /** A clause or option the reading doesn't know: the file's names then resolve to nothing. */
    odd: boolean;
};

const FLAGS: ReadonlySet<string> = new Set(["reload", "reload-all", "verbose"]);
const OPTIONS: ReadonlySet<string> = new Set(["as", "as-alias", "refer", "rename", "exclude", "only", "refer-macros", "include-macros", "default"]);

type Reader = { t: Flat; p: Platform; info: NsInfo };

const markOdd = (r: Reader) => {
    r.info.odd = true;
};

const formsIn = ({ t, p }: Reader, n: number): number[] => formsOf(t, n, p);
const namesIn = (r: Reader, n: number): string[] => formsIn(r, n).flatMap((x) => plainName(r.t, x) ?? []);

const pairsIn = (r: Reader, n: number): Map<string, string> =>
    new Map(
        pairsOf(formsIn(r, n)).flatMap(([x, y]) => {
            const [a, b] = [plainName(r.t, x), plainName(r.t, y)];
            return a !== null && b !== null ? [[a, b] as const] : [];
        })
    );

/** `:k v …`, the flags aside; null when one has no value or no keyword. */
const optionsOf = (t: Flat, vs: readonly number[]): Map<string, number> | null => {
    const o = new Map<string, number>();
    const read = (i: number): boolean => {
        if (i >= vs.length) return true;
        const k = kwName(t, vs[i]);
        if (k !== null && FLAGS.has(k)) return read(i + 1);
        if (k === null || vs[i + 1] === undefined) return false;
        o.set(k, vs[i + 1]);
        return read(i + 2);
    };
    return read(0) ? o : null;
};

const libOf = (t: Flat, n: number | undefined): string | null => (n !== undefined && t.type[n] === "str_lit" ? textOf(t, n) : plainName(t, n));

/** `a.b`, `[a.b :as x :refer [f]]`, `"lib"`. */
const readSpec = (r: Reader, ns: string, opts: readonly number[], macros: boolean, use: boolean): void => {
    const { t, info } = r;
    info.requires.push(ns);
    const o = optionsOf(t, opts);
    if (!o || [...o.keys()].some((k) => !OPTIONS.has(k))) return markOdd(r);
    const named = (k: string) => {
        const v = o.get(k);
        return v === undefined ? null : plainName(t, v);
    };
    const alias = named("as");
    if (alias !== null) info.aliases.set(alias, ns);
    const keywordAlias = named("as-alias");
    if (keywordAlias !== null) info.keywordAliases.add(keywordAlias);
    if (macros || o.has("include-macros") || o.has("refer-macros")) info.macros.add(ns);
    const renames = o.get("rename");
    const rename = renames === undefined ? new Map<string, string>() : pairsIn(r, renames);
    const excludes = o.get("exclude");
    const exclude = new Set(excludes === undefined ? [] : namesIn(r, excludes));
    const refer = (x: number, macro: boolean) => {
        const n = plainName(t, x);
        if (n === null) return markOdd(r);
        if (!exclude.has(n)) info.refers.set(rename.get(n) ?? n, { ns, name: n, node: nameNode(t, x), macro });
    };
    // As `clojure.core/refer` reads them: `:refer`'s names, else `:use`'s `:only`, else every public var, less `:exclude`'s; `:require` refers only with `:refer`.
    const referred = o.get("refer") ?? (use ? o.get("only") : undefined);
    const all = referred === undefined ? use : kwName(t, referred) === "all";
    if (all) info.referAll.push({ ns, exclude, rename });
    if (!all && referred !== undefined) formsIn(r, referred).forEach((x) => refer(x, macros));
    const referMacros = o.get("refer-macros");
    if (referMacros !== undefined) formsIn(r, referMacros).forEach((x) => refer(x, true));
    // `["lib" :default name]`: a JavaScript library's default export.
    const byDefault = named("default");
    if (byDefault !== null) info.refers.set(byDefault, { ns, name: "default", node: -1, macro: false });
};

const REFER_CLOJURE = lookup<(r: Reader, v: number) => void>({
    exclude: (r, v) => namesIn(r, v).forEach((s) => r.info.core.exclude.add(s)),
    only: (r, v) => {
        r.info.core.only = new Set(namesIn(r, v));
    },
    rename: (r, v) => pairsIn(r, v).forEach((to, from) => r.info.core.rename.set(to, from)),
});

const readReferClojure = (r: Reader, opts: readonly number[]): void => {
    const o = optionsOf(r.t, opts);
    if (!o) return markOdd(r);
    o.forEach((v, key) => (REFER_CLOJURE(key) ?? markOdd)(r, v));
};

/** One entry of a `:require` or `:use` clause: a flag, a libspec, or a prefix list. */
const readEntry = (r: Reader, x: number, macros: boolean, use: boolean): void => {
    const { t, info } = r;
    if (t.type[x] === "kwd_lit") {
        info.odd ||= !FLAGS.has(kwName(t, x) ?? "");
        return;
    }
    const one = libOf(t, x);
    if (one !== null) return readSpec(r, one, [], macros, use);
    const ps = t.type[x] === "vec_lit" || t.type[x] === "list_lit" ? formsIn(r, x) : [];
    const head = libOf(t, ps[0]);
    if (head === null) return markOdd(r);
    // A vector whose second form is a keyword, or a lone name, is one libspec; anything else a prefix list, `(a [b :as ab] c)`.
    if (t.type[x] === "vec_lit" && (ps.length === 1 || t.type[ps[1]] === "kwd_lit")) return readSpec(r, head, ps.slice(1), macros, use);
    ps.slice(1).forEach((y) => {
        const ys = t.type[y] === "vec_lit" ? formsIn(r, y) : [];
        const sub = libOf(t, y) ?? libOf(t, ys[0]);
        if (sub === null) return markOdd(r);
        readSpec(r, `${head}.${sub}`, ys.slice(1), macros, use);
    });
};

const entriesOf =
    (macros: boolean, use: boolean) =>
    (r: Reader, xs: readonly number[]): void =>
        xs.forEach((x) => readEntry(r, x, macros, use));

const nothing = () => {};

const CLAUSES = lookup<(r: Reader, rest: readonly number[]) => void>({
    "refer-clojure": readReferClojure,
    require: entriesOf(false, false),
    use: entriesOf(false, true),
    "require-macros": entriesOf(true, false),
    "use-macros": entriesOf(true, true),
    import: nothing,
    "gen-class": nothing,
});

/** One clause: `(:require …)`, `(:use …)`, their `-macros`, `(:refer-clojure …)`; a docstring, an attribute map, `:import` and `:gen-class` give nothing. */
const readClause = (r: Reader, clause: number): void => {
    const { t } = r;
    if (t.type[clause] === "str_lit" || t.type[clause] === "map_lit") return;
    const parts = t.type[clause] === "list_lit" ? formsIn(r, clause) : [];
    const read = CLAUSES(kwName(t, parts[0]) ?? "");
    if (!read) return markOdd(r);
    read(r, parts.slice(1));
};

/** `(ns name doc? attrs? clauses…)`; null when it names no namespace. */
export const readNs = (t: Flat, form: number, p: Platform): NsInfo | null => {
    const vs = formsOf(t, form, p);
    const name = plainName(t, vs[1]);
    if (name === null) return null;
    const info: NsInfo = { name, aliases: new Map(), keywordAliases: new Set(), refers: new Map(), referAll: [], macros: new Set(), core: { exclude: new Set(), only: null, rename: new Map() }, requires: [], odd: false };
    const r: Reader = { t, p, info };
    vs.slice(2).forEach((clause) => readClause(r, clause));
    return info;
};

/** The alias itself when it names none; "" for an alias of keywords only. */
export const targetOf = (ns: NsInfo | null, alias: string): string => ns?.aliases.get(alias) ?? (ns?.keywordAliases.has(alias) ? "" : alias);

/** Null when `:refer-clojure`'s `:exclude`, `:only` or `:rename` leaves the name no core var. */
export const coreName = (ns: NsInfo | null, name: string): string | null => {
    const c = ns?.core;
    const core = c?.rename.get(name) ?? (c && [...c.rename.values()].includes(name) ? null : name);
    return core === null || c?.exclude.has(core) || (c?.only && !c.only.has(core)) ? null : core;
};

/** A renamed var goes by its new name only. */
export const originalName = (ra: ReferAll, name: string): string | null => {
    const from = [...ra.rename].find(([, to]) => to === name)?.[0] ?? (ra.rename.has(name) ? null : name);
    return from === null || ra.exclude.has(from) ? null : from;
};
