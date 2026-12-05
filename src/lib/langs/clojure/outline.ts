import { pushTo } from "../../core/maps.ts";
import type { RulesFile } from "../../engine/rule-table.ts";
import { nodesWhere, textOf, type Flat } from "../../engine/syntax.ts";
import type { Unit } from "../../engine/pack.ts";
import { CORE_MACROS, CORE_NS, DEFINES, LIBRARIES, LOAD_TIME, SPECIAL } from "./core.ts";
import { ALIASES, effectsOf, EVALS, LOADS, REFERS, UNALIASES, type Effects } from "./effects.ts";
import { branchOf, formsOf, kwName, plainName, symOf, valuesOf, type Platform, type Sym } from "./forms.ts";
import { coreName, originalName, readNs, targetOf, type NsInfo } from "./ns.ts";

/**
 * `kind`: `fn`, `macro`, `value`, `multi`, `protocol`, a protocol's `method`, a record's `ctor`, or `class` (a
 * record's, type's or interface's own name, seen in its file only). A `guess` macro is one only because its file may
 * make any of its vars one; `guess` keeps the kind it had.
 */
export type Def = { name: string; kind: string; top: number; start: number; private: boolean; unit?: Unit; guess?: string };

export type Outline = {
    ns: NsInfo | null;
    /** -1 for none. */
    nsTop: number;
    tops: number[];
    /** The first top-level form outside the namespace: an `in-ns` or a second `ns`. */
    end: number;
    defs: Map<string, Def[]>;
    /** Each name's first `declare`. */
    declared: Map<string, number>;
    /** Names a form of unknown meaning may define. */
    maybe: Set<string>;
    /** The namespace may hold vars no form of the file shows (`load`, an odd `ns`): its names resolve to nothing. */
    open: boolean;
    /** A name nothing the file shows gives may be any namespace's: a `use`, `refer` or `require` outside the `ns` form, or no `ns` form. */
    openRefers: boolean;
    /** An alias added outside the `ns` form may shadow a namespace's whole name, Clojure reading aliases first (`aliased`); any alias may be dropped (`unaliased`). */
    aliased: boolean;
    unaliased: boolean;
    fx: Effects;
};

/**
 * The file's own def a name means in top-level form `top` at `at`: defined in an earlier form, in that one before
 * `at`, or declared before it (`strict`: earlier forms only, as a syntax quote reads it). Undefined when the
 * namespace defines no such name; null when no one def is proven.
 */
export const ownDef = (o: Outline, name: string, top: number, at: number, strict: boolean): Def | null | undefined => {
    const defs = o.defs.get(name);
    const declared = o.declared.get(name) ?? Infinity;
    if (!defs) return undefined;
    const d = defs[0];
    return defs.length === 1 && !o.maybe.has(name) && (d.top < top || (!strict && ((d.top === top && d.start <= at) || declared < top))) ? d : null;
};

/** `*` in a file of no namespace. */
export const meant = (o: Outline, s: Sym): [string, string][] => {
    if (s.ns !== null) return [[o.ns?.aliases.get(s.ns) ?? s.ns, s.name]];
    if (!o.ns) return [["*", s.name]];
    if (o.defs.has(s.name)) return [[o.ns.name, s.name]];
    const r = o.ns.refers.get(s.name);
    if (r) return [[r.ns, r.name]];
    return o.ns.referAll.flatMap((ra): [string, string][] => {
        const name = originalName(ra, s.name);
        return name === null ? [] : [[ra.ns, name]];
    });
};

/**
 * Clojure refuses another namespace's private var but through `#'` (`byVar`) or inside a macro the code
 * names; ClojureScript only warns. So `(t2/select :m (db/secret))` keeps its line to the private `db/secret`:
 * were `t2/select` a function, the code wouldn't compile.
 */
export const accessible = (d: Def, p: Platform, byVar: boolean): boolean => !d.private || byVar || p.host === "cljs";

/** clojure.test is cljs.test in ClojureScript, and so on. */
export const libraryOf = (ns: string) => LIBRARIES.get(ns) ?? LIBRARIES.get(ns.replace(/^clojure\./, "cljs.")) ?? LIBRARIES.get(ns.replace(/^cljs\./, "clojure."));

/** A qualified head of a library reads as that library's form; an unqualified one must name a var the file can reach (`deftest` is no clojure.core var). A qualified `def` (`s/def`) defines none. */
const defHead = (o: Outline, head: Sym): string | null => {
    const target = head.ns === null ? "" : targetOf(o.ns, head.ns);
    if (libraryOf(target)) return /^(clojure|cljs)\.test$/.test(target) && head.name === "deftest" ? "deftest" : null;
    const n = head.name;
    if (head.ns === null && !(SPECIAL.has(n) || (n !== "deftest" && coreName(o.ns, n) === n) || o.defs.has(n) || o.ns?.refers.has(n) || o.ns?.referAll.length || o.openRefers)) return null;
    return DEFINES.has(n) && (head.ns === null || n !== "def" || CORE_NS.has(target)) ? n : null;
};

/** A special form, a function of the file's own, clojure.core's (but `intern`), a library's. An unqualified name nothing else gives is clojure.core's. */
const definesNothing = (o: Outline, head: Sym): boolean => {
    if (head.ns !== null) {
        const target = targetOf(o.ns, head.ns);
        return (CORE_NS.has(target) || !!libraryOf(target)) && head.name !== "intern";
    }
    if (SPECIAL.has(head.name)) return true;
    if (head.name === "intern" || o.ns?.refers.has(head.name) || o.ns?.referAll.length || o.openRefers || o.maybe.has(head.name)) return false;
    const own = o.defs.get(head.name);
    return own ? own.every((d) => (d.guess ?? d.kind) !== "macro") : coreName(o.ns, head.name) === head.name && CORE_MACROS.get(head.name) !== "unknown";
};

const mentioned = (t: Flat, form: number, p: Platform): string[] =>
    formsOf(t, form, p)
        .slice(1)
        .flatMap((x) => (t.type[x] === "quoting_lit" ? formsOf(t, x, p) : [x]))
        .flatMap((y) => (t.type[y] === "vec_lit" || t.type[y] === "list_lit" ? formsOf(t, y, p) : [y]))
        .flatMap((z) => plainName(t, z) ?? []);

/** The kinds a meta write may turn into a macro. */
export const MAY_BE_MACROS: ReadonlySet<string> = new Set(["fn", "value", "multi"]);

const PRIVATE = /\^:private\b|:private\s+true/;
const MACRO = /\^:macro\b|:macro\s+true/;

/** Its name's, and a `defn`'s or `defmulti`'s attribute maps, before its parameters or after its arities. */
const metaOf = (t: Flat, vs: readonly number[], shape: string): string => {
    const attrs = (i: number): string => {
        if (i >= vs.length) return "";
        if (kwName(t, vs[i]) === "-") return attrs(i + 2);
        const type = t.type[vs[i]];
        if (type === "map_lit") return textOf(t, vs[i]) + attrs(i + 1);
        return type === "str_lit" || (type === "list_lit" && shape === "defn") ? attrs(i + 1) : "";
    };
    return textOf(t, vs[1]) + (shape === "defn" || shape === "defmulti" ? attrs(2) : "");
};

const defsOf = (t: Flat, form: number, head: string, p: Platform, top: number, unit: Unit | undefined, add: (d: Def) => void) => {
    const defined = DEFINES.get(head);
    if (!defined) return;
    const [what, shape] = defined;
    const vs = formsOf(t, form, p);
    const name = plainName(t, vs[1]);
    if (name === null || what === "method") return;
    const meta = metaOf(t, vs, shape);
    const def = (n: string, kind: string) => add({ name: n, kind, top, start: t.start[form], private: head === "defn-" || PRIVATE.test(meta), ...(unit ? { unit } : {}) });
    switch (what) {
        case "record":
        case "type":
        case "interface":
            def(name, "class");
            if (what !== "interface") def(`->${name}`, "ctor");
            if (what === "record") def(`map->${name}`, "ctor");
            return;
        case "protocol":
            def(name, "value");
            return vs
                .slice(2)
                .flatMap((sig) => (t.type[sig] === "list_lit" ? (plainName(t, formsOf(t, sig, p)[0]) ?? []) : []))
                .forEach((method) => def(method, "method"));
    }
    def(name, MACRO.test(meta) ? "macro" : what);
};

const inert = (t: Flat, n: number, p: Platform): boolean => {
    const x = t.parent[n];
    if (x <= 0) return false;
    const type = t.type[x];
    if (type === "quoting_lit" || type === "syn_quoting_lit" || type === "dis_expr" || (type === "list_lit" && plainName(t, valuesOf(t, x)[0]) === "comment")) return true;
    if ((type === "read_cond_lit" || type === "splicing_read_cond_lit") && branchOf(t, x, p) !== n) return true;
    return inert(t, x, p);
};

/** The names a def or an `intern` anywhere but where `collected` holds (in a function, a macro's form) may define at any time, a record's constructors too. */
const definedAnytime = (t: Flat, p: Platform, collected: ReadonlySet<number>): string[] =>
    nodesWhere(t, (n) => t.type[n] === "list_lit" && t.parent[n] !== 0 && !collected.has(n)).flatMap((n) => {
        const vs = valuesOf(t, n);
        const head = symOf(t, vs[0] ?? -1);
        if (!head || inert(t, n, p)) return [];
        const name = DEFINES.has(head.name) && head.name !== "defmethod" ? plainName(t, vs[1]) : null;
        return [...(head.name === "intern" ? mentioned(t, n, p) : []), ...(name === null ? [] : [name, `->${name}`, `map->${name}`])];
    });

/** `extra`: effects the vars its code names may have; `keep`: which names in code may have one (all by default); `quiet`: none counted. */
export const readOutline = (f: RulesFile, p: Platform, opts: { extra?: number; keep?: (n: number) => boolean; quiet?: true } = {}): Outline => {
    const t = f.flat;
    const tops = formsOf(t, 0, p);
    const heads = tops.map((form) => (t.type[form] === "list_lit" ? symOf(t, formsOf(t, form, p)[0] ?? -1) : null));
    const nsAt = heads.findIndex((h) => h?.ns === null && h.name === "ns");
    const ns = nsAt < 0 ? null : readNs(t, tops[nsAt], p);
    const fx = effectsOf(t, tops, heads, nsAt, p, ns, opts.keep);
    const bits = opts.quiet ? 0 : fx.bits.reduce((a, b) => a | b, opts.extra ?? 0);
    // With no `ns` form, the file is `load`ed into a namespace whose refers it can't see.
    const o: Outline = { ns: null, nsTop: -1, tops, end: tops.length, defs: new Map(), declared: new Map(), maybe: new Set(), open: !!(bits & (LOADS | EVALS)), openRefers: !!(bits & REFERS) || nsAt < 0, aliased: !!(bits & ALIASES), unaliased: !!(bits & UNALIASES), fx };
    // A file that may make any of its vars a macro (`fx.macros`) makes every function, value and multimethod a guessed one.
    const add = (d: Def) => pushTo(o.defs, d.name, fx.macros && MAY_BE_MACROS.has(d.kind) ? { ...d, kind: "macro", guess: d.kind } : d);
    const collected = new Set<number>();
    const read = (form: number, head: Sym, i: number) => {
        const kind = defHead(o, head);
        if (kind !== null) {
            collected.add(form);
            return defsOf(t, form, kind, p, i, f.unitByNode.get(form), add);
        }
        if (head.ns === null && LOAD_TIME.has(head.name))
            return formsOf(t, form, p)
                .slice(1)
                .forEach((x) => {
                    const h = t.type[x] === "list_lit" ? symOf(t, formsOf(t, x, p)[0] ?? -1) : null;
                    if (h) read(x, h, i);
                });
        if (!definesNothing(o, head)) mentioned(t, form, p).forEach((name) => o.maybe.add(name));
    };
    const plainAt = (i: number): string | null => {
        const h = heads[i];
        return h?.ns === null ? h.name : null;
    };
    const declare = (form: number, i: number) =>
        formsOf(t, form, p).forEach((x) => {
            const name = plainName(t, x);
            if (name !== null && !o.declared.has(name)) o.declared.set(name, i);
        });
    const readTop = (form: number, i: number): void => {
        const head = heads[i];
        if (plainAt(i) === "declare") return declare(form, i);
        if (head) read(form, head, i);
    };
    const readRange = (from: number, to: number) => tops.slice(from, to).forEach((form, j) => readTop(form, from + j));
    const nextNs = (from: number): number => {
        const at = tops.findIndex((_, i) => i >= from && (plainAt(i) === "ns" || plainAt(i) === "in-ns"));
        return at < 0 ? tops.length : at;
    };
    /** The forms up to the first `ns` or `in-ns`. The namespace's `ns` form, with no def before it, opens the namespace, which runs to the next. */
    const readTops = (): number => {
        const first = nextNs(0);
        readRange(0, first);
        if (first !== nsAt || o.defs.size + o.maybe.size > 0) return first;
        o.ns = ns;
        o.nsTop = nsAt;
        o.open ||= !ns || ns.odd;
        const end = nextNs(nsAt + 1);
        readRange(nsAt + 1, end);
        return end;
    };
    o.end = readTops();
    o.openRefers ||= !o.ns;
    definedAnytime(t, p, collected).forEach((name) => o.maybe.add(name));
    return o;
};
