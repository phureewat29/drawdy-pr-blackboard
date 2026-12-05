/**
 * What a file's forms may do to a namespace that no def form shows. Each top-level form is read apart, with the vars
 * it names, so the resolver can follow a wrapper's effects to the code that calls it.
 */

import { children, textOf, type Flat } from "../../engine/syntax.ts";
import { wordSet } from "../../core/text.ts";
import { byName, CORE_NS, DEFINES } from "./core.ts";
import { formsOf, partsOf, plainName, symOf, type Platform, type Sym } from "./forms.ts";
import { leavesMacro } from "./meta.ts";
import { coreName, targetOf, type NsInfo } from "./ns.ts";
import { javaFinds, NS_LOOKUPS, quotedNames, symbolOf, type QuotedNames } from "./quoted.ts";

/** `EVALS`: forms built in code may be evaluated; being code the files show, that stays in its file. */
export const REFERS = 1;
export const LOADS = 2;
export const ALIASES = 4;
export const UNALIASES = 8;
export const MACROS = 16;
export const EVALS = 32;

const RA = REFERS | ALIASES;
/** ClojureScript has no `load` or `refer`. */
const CLJ_CALLS = byName([[RA, "require use"], [REFERS, "refer refer-clojure"], [ALIASES, "alias"], [UNALIASES, "ns-unalias"], [LOADS, "load load-file load-string load-reader"], [EVALS, "eval"]]);
const CLJS_CALLS = byName([[RA, "require use require-macros use-macros"], [REFERS, "refer-clojure"], [ALIASES, "alias"], [UNALIASES, "ns-unalias"], [LOADS, "load-file"], [EVALS, "eval"]]);
/** The Namespace class's methods: `(.refer *ns* 'f #'v)`. */
const METHODS = byName([[REFERS, ".refer"], [ALIASES, ".addAlias"], [UNALIASES, ".removeAlias"], [LOADS, ".intern"]]);

/** `now`: the name runs as the file loads, not in a function's body. */
type Named = Sym & { now: boolean };

/**
 * Per top-level form: `bits` on the file itself (not the code a syntax quote builds, which runs where it is
 * placed); `call` when the form's var is called; `mention` of every trigger name it mentions, quoted or as a
 * string; `builds` code of names (1: `eval` or a `resolve` of a name not written out; 2: a macro's def; 4: code
 * read from text); `vars` the vars it names as vars (`#'x`), finds by name or takes whole (`ns/*`). `macros`: any
 * var of the file may be a macro; `code`: a name in code (not quoted) has an effect; `interns`: what an `intern`
 * into another namespace defines (`*`: any name).
 */
export type Effects = {
    bits: number[];
    call: number[];
    mention: number[];
    builds: number[];
    names: Named[][];
    vars: Sym[][];
    macroVars: Sym[];
    interns: Sym[];
    macros: boolean;
    code: boolean;
    methods: (Sym & { top: number })[];
    impls: { name: string; top: number }[];
};

/** Bodies that run when the var is called, not as the file loads; a `fn` a def holds too, but one passed to a call may run now (`(mapv (fn …) xs)`). */
const LATER: ReadonlySet<string> = wordSet("defn defn- defmacro defmethod definline deftest deftest- deftype defrecord extend-type extend-protocol extend");
const FNS: ReadonlySet<string> = new Set(["fn", "fn*"]);

const RESOLVES: ReadonlySet<string> = new Set(["resolve", "ns-resolve", "requiring-resolve", "find-var", "intern"]);
const NAME_MAPS: ReadonlySet<string> = new Set(["ns-publics", "ns-interns", "ns-map", "ns-refers"]);
/** A form may take every var of the namespace these give. */
const WHOLE: ReadonlySet<string> = new Set(["ns-publics", "ns-interns", "the-ns", "find-ns"]);
const META_METHODS: ReadonlySet<string> = new Set([".alterMeta", ".resetMeta", ".setMeta", ".setMacro"]);
const LIST_BUILDERS: ReadonlySet<string> = new Set(["list", "list*", "cons"]);
/** `"require"`, `"clojure.core/require"`. */
const NAME = /^[^\s"\\/]+(\/[^\s"\\/]+)?$/;
/** Each method a list headed by its name. */
const IMPLS: ReadonlySet<string> = wordSet("extend-protocol extend-type extend defrecord deftype reify specify specify! proxy");
const MACRO_META = /\^:macro\b|:macro\s+true/;

/** `data`: a place no code is (a def's name, a `case` constant, quoted data); `mention`: data a macro may still build code of; `template`: a syntax quote's code; `later`: a function's body; `held`: a def's value (`(defmulti m dispatch)`). */
type At = { top: number; data: boolean; quoted: boolean; mention: boolean; template: boolean; later: boolean; held: boolean; macro: boolean };

/** `h`: the symbol heading it as a list (`#(f %)` too); `plain`: its name when unqualified. */
type Form = { n: number; type: string; vs: number[]; h: Sym | null; plain: string | null };

/** One argument of clojure.core's `require`: nothing for a quoted name or a flag; anything for one not written out. */
const requireArg = (t: Flat, x: number): number => {
    if (t.type[x] === "kwd_lit") return 0;
    if (t.type[x] !== "quoting_lit") return RA;
    const text = textOf(t, x);
    return (/:refer/.test(text) ? REFERS : 0) | (/:as\b/.test(text) ? ALIASES : 0);
};

/** Past the forms after a head that are names, no code: a def's name, `declare`'s names. */
const namesEnd = (h: Sym | null, plain: string | null, count: number): number => {
    if (h && DEFINES.has(h.name)) return 2;
    return plain === "declare" ? count : 1;
};

const methodHeads = (t: Flat, p: Platform, x: number): number[] => {
    if (t.type[x] === "list_lit") return formsOf(t, x, p).slice(0, 1);
    return t.type[x] === "map_lit" ? formsOf(t, x, p).filter((_, i) => i % 2 === 0) : [];
};

const evalsIn = (t: Flat, p: Platform, ns: NsInfo | null, n: number): boolean => {
    const s = symOf(t, n);
    if (s) return s.name === "eval" && (s.ns === null || CORE_NS.has(targetOf(ns, s.ns)));
    const vs = formsOf(t, n, p);
    const h = t.type[n] === "list_lit" ? plainName(t, vs[0]) : null;
    return t.type[n] !== "quoting_lit" && h !== "quote" && h !== "comment" && vs.some((x) => evalsIn(t, p, ns, x));
};

/** A core function's effects, unless the file defines the name before it or refers it; a wrapper's of another namespace (`classloader/require`) counts, but for `load`. */
const symbolEffects = (t: Flat, p: Platform, ns: NsInfo | null, tops: readonly number[], heads: readonly (Sym | null)[], quotedName: QuotedNames["quotedName"]) => {
    const calls = p.host === "cljs" ? CLJS_CALLS : CLJ_CALLS;
    const own = new Map<string, number>();
    tops.forEach((x, i) => {
        const h = heads[i];
        const name = h && DEFINES.has(h.name) ? plainName(t, formsOf(t, x, p)[1]) : null;
        if (name !== null && !own.has(name)) own.set(name, t.start[x]);
    });
    const mine = (s: Sym, at: number) => s.ns === null && (own.get(s.name) ?? Infinity) < at;
    /** Null for a name the file defines before `at`, refers, or leaves out (`:refer-clojure`). */
    const coreOf = (s: Sym, at: number): string | null => {
        if (s.ns !== null) return CORE_NS.has(targetOf(ns, s.ns)) ? s.name : null;
        return ns?.refers.has(s.name) || mine(s, at) ? null : coreName(ns, s.name);
    };
    const mapOwner = (x: number | undefined): string | null => (plainName(t, x) === "*ns*" ? "*ns*" : (quotedName(x)?.name ?? null));

    const effect = (s: Sym, at: number, args: readonly number[] | null): number => {
        const method = s.ns === null ? METHODS.get(s.name) : undefined;
        if (method !== undefined) return method;
        const core = coreOf(s, at);
        // A namespace's map of names holds `require`, `load` and `eval` for the taking: clojure.core's (`ns-publics`), or one's refers (`ns-map` of `*ns*` or a namespace written out).
        const owner = args ? mapOwner(args[0]) : null;
        if (owner !== null && (core === "ns-map" || core === "ns-refers" || ((core === "ns-publics" || core === "ns-interns") && CORE_NS.has(owner)))) return RA | LOADS;
        const k = core === null ? undefined : calls.get(core);
        if (k === undefined) return mine(s, at) ? 0 : (calls.get(s.name) ?? 0) & (RA | UNALIASES);
        if (args && (core === "require" || core === "require-macros")) return args.reduce((ks, x) => ks | requireArg(t, x), 0);
        // `(eval (read-string …))` runs code from text, as `load` does.
        return core === "eval" && args?.some((x) => /\b(read|read-string|slurp)\b/.test(textOf(t, x))) ? LOADS : k;
    };

    return { effect, defines: (name: string) => own.has(name) };
};

const createRecord = (t: Flat, p: Platform, ns: NsInfo | null, tops: readonly number[], heads: readonly (Sym | null)[], keep: ((n: number) => boolean) | undefined) => {
    const { quotedName, strOf, nsNamed, varOf } = quotedNames(t, p);
    const { effect, defines } = symbolEffects(t, p, ns, tops, heads, quotedName);
    const fx: Effects = { bits: tops.map(() => 0), call: tops.map(() => 0), mention: tops.map(() => 0), builds: tops.map(() => 0), names: tops.map(() => []), vars: tops.map(() => []), macroVars: [], interns: [], macros: false, code: false, methods: [], impls: [] };

    const effects = (k: number, at: At) => {
        fx.call[at.top] |= k;
        if (!at.template) fx.bits[at.top] |= k;
    };

    /** A call that may set a var's `:macro`; one on a var it can't name may make any of the file's a macro, and any its top-level form names (`fx.vars`). */
    const metaWrite = (h: Sym, vs: readonly number[], at: At) => {
        const name = h.ns === null || CORE_NS.has(targetOf(ns, h.ns)) ? h.name : "";
        const sets = name === "alter-meta!" || name === "reset-meta!" ? !leavesMacro(t, p, name, vs.slice(2)) : META_METHODS.has(name) || (name === "." && plainName(t, vs[2]) === "setMacro");
        if (!sets) return;
        const v = varOf(vs[1] ?? -1);
        if (v) {
            fx.macroVars.push(v);
            return;
        }
        if (v === null) {
            fx.macros = true;
            effects(MACROS, at);
        }
    };

    /** `(intern ns name …)`: into `*ns*` as the file loads, the file's own (`outline.ts` reads a name written out); in a function's body, its caller's, any var. */
    const intern = (vs: readonly number[], at: At) => {
        const nsForm = vs[1] !== undefined && t.type[vs[1]] === "list_lit" && NS_LOOKUPS.has(plainName(t, formsOf(t, vs[1], p)[0]) ?? "") ? formsOf(t, vs[1], p)[1] : vs[1];
        const here = plainName(t, nsForm) === "*ns*";
        const target = here ? null : (quotedName(nsForm)?.name ?? null);
        const name = quotedName(vs[2])?.name ?? "*";
        if (here && (at.later || at.template)) {
            fx.call[at.top] |= LOADS;
            return;
        }
        if (!here && target !== ns?.name) {
            fx.interns.push({ ns: target ?? "*", name });
            return;
        }
        if (name === "*") effects(LOADS, at);
    };

    /** Quoted, a symbol may still be built into code. */
    const symbol = (n: number, args: readonly number[] | null, at: At, quoted: boolean) => {
        const s = symOf(t, n);
        if (!s) return;
        const code = !quoted && !(s.ns === null && METHODS.has(s.name));
        if (code && keep && !keep(n)) return;
        if (s.ns !== null || defines(s.name) || ns?.refers.has(s.name) || ns?.referAll.length) fx.names[at.top].push({ ...s, now: !at.later && (args !== null || !at.held) });
        // In code a macro or an `eval` builds, a call's arguments may be added later (`(concat '(require) more)`).
        const k = effect(s, t.start[n], quoted && at.macro ? null : args);
        effects(k, at);
        if (!at.template) fx.mention[at.top] |= k;
        fx.code ||= code && k !== 0;
        fx.macros ||= s.name.endsWith("setMacro");
    };

    /** Quoted data a macro may build code of (`(apply list ['require …])`), and strings it may make names of (`(symbol "require")`). */
    const atom = (n: number, at: At) => {
        switch (t.type[n]) {
            case "kwd_lit": {
                const k = partsOf(t, n);
                if (k) fx.macros ||= k.ns === null && k.name === "macro";
                return;
            }
            case "sym_lit": {
                if (!at.data) return symbol(n, null, at, at.quoted);
                const s = symOf(t, n);
                if (s && at.mention && !at.template) fx.mention[at.top] |= effect(s, t.start[n], null);
                return;
            }
            case "str_lit": {
                const text = strOf(n);
                if ((!at.data || at.mention) && !at.template && text !== null && NAME.test(text)) fx.mention[at.top] |= effect(symbolOf(text), t.start[n], null);
            }
        }
    };

    const call = (h: Sym, vs: readonly number[], at: At) => {
        metaWrite(h, vs, at);
        const core = h.ns === null || CORE_NS.has(targetOf(ns, h.ns));
        if (h.name === "intern" && core) intern(vs, at);
        // Code built of names: `eval`, `resolve` of a name not written out, a namespace's map of names.
        if ((core && (h.name === "eval" || (RESOLVES.has(h.name) && h.name !== "intern" && !quotedName(vs[h.name === "ns-resolve" ? 2 : 1])) || NAME_MAPS.has(h.name))) || javaFinds(h)) fx.builds[at.top] |= 1;
        // Code read from text (`read-string`) may hold any name.
        if (core && !at.template && (h.name === "read-string" || h.name === "read")) fx.builds[at.top] |= 4;
        const multi = h.name === "defmethod" || (h.ns === null && h.name === ".addMethod") ? symOf(t, vs[1] ?? -1) : null;
        if (multi) fx.methods.push({ ...multi, top: at.top });
        if (!IMPLS.has(h.name)) return;
        fx.impls.push(
            ...vs
                .slice(1)
                .flatMap((x) => methodHeads(t, p, x))
                .flatMap((m) => {
                    const s = partsOf(t, m);
                    return s ? [{ name: s.name, top: at.top }] : [];
                })
        );
    };

    /** A local named `intern` is no core var (`keep`); a method (`.setMacro`, `(. v setMacro)`) is never a local. */
    const head = (h: Sym, vs: readonly number[], at: At) => {
        if (at.quoted || !keep || keep(vs[0]) || (h.ns === null && h.name.startsWith("."))) call(h, vs, at);
        symbol(vs[0], vs.slice(1), at, at.quoted);
    };

    /** A meta write on a var it can't name may be on any var a form names (`#'x`), finds (`(ns-resolve 'app.m n)`) or takes (`(ns-publics 'app.m)`). */
    const varsTaken = ({ n, type, vs, h, plain }: Form, at: At) => {
        const v = type === "var_quoting_lit" || plain === "var" || (h && !at.data && (RESOLVES.has(h.name) || javaFinds(h)) && h.name !== "intern") ? varOf(n) : null;
        if (v && !at.data) fx.vars[at.top].push(v);
        const whole = h && !at.data && WHOLE.has(plain ?? "") ? nsNamed(vs[1]) : null;
        if (whole !== null) fx.vars[at.top].push({ ns: whole, name: "*" });
    };

    /** `defmacro`, or a def whose metadata says `:macro` (`(defn ^:macro m …)`). */
    const macroDef = (h: Sym | null, vs: readonly number[], at: At): boolean => {
        const macro = !!h && (h.name === "defmacro" || (DEFINES.has(h.name) && MACRO_META.test(vs.slice(1, 4).map((x) => (t.type[x] === "sym_lit" || t.type[x] === "map_lit" ? textOf(t, x) : "")).join(" "))));
        if (macro && !at.data) fx.builds[at.top] |= 2;
        return macro;
    };

    return { fx, symbol, atom, head, varsTaken, macroDef };
};

/** Every top-level form but the `ns` form (`skip`), `comment` forms aside. `keep`: which names in code are code, not a local or a binding. */
export const effectsOf = (t: Flat, tops: readonly number[], heads: readonly (Sym | null)[], skip: number, p: Platform, ns: NsInfo | null, keep?: (n: number) => boolean): Effects => {
    const record = createRecord(t, p, ns, tops, heads, keep);

    const formAt = (n: number): Form => {
        const type = t.type[n];
        const vs = formsOf(t, n, p);
        const h = type === "list_lit" || type === "anon_fn_lit" ? symOf(t, vs[0] ?? -1) : null;
        return { n, type, vs, h, plain: h?.ns === null ? h.name : null };
    };

    /** Metadata is evaluated: `(def ^{:k (require …)} v …)`. */
    const meta = (n: number, at: At) =>
        children(t, n)
            .filter((c) => t.field[c] === "meta" || t.field[c] === "old_meta")
            .forEach((c) => formsOf(t, c, p).forEach((x) => visit(x, { ...at, data: false, quoted: true, mention: false })));

    /** A quoted name is data, but where `resolve` finds its var (`((resolve 'require) …)`), or where a macro or an `eval` builds a form it heads (`(list 'require …)`, `` `(~'require …) ``). */
    const quote = ({ n, type, vs }: Form, at: At) => {
        const x = vs[type === "quoting_lit" ? 0 : 1];
        const up = t.type[t.parent[n]] === "unquoting_lit" ? t.parent[n] : n;
        const parent = t.type[t.parent[up]] === "list_lit" ? formsOf(t, t.parent[up], p) : [];
        const builds = parent[0] === up || (parent[1] === up && LIST_BUILDERS.has(plainName(t, parent[0]) ?? ""));
        // `(list 'quote 'load)` builds `(quote load)`: a name, no call.
        const prior = parent[parent.indexOf(up) - 1];
        const quotes = prior !== undefined && t.type[prior] === "quoting_lit" && plainName(t, formsOf(t, prior, p)[0]) === "quote";
        if (x === undefined) return;
        if (t.type[x] === "sym_lit" && !at.data && (RESOLVES.has(plainName(t, parent[0]) ?? "") || javaFinds(symOf(t, parent[0] ?? -1)) || (at.macro && builds))) record.symbol(x, null, at, true);
        visit(x, { ...at, data: at.data || !at.macro || t.type[x] !== "list_lit", quoted: true, mention: !at.data && !quotes });
    };

    /** A value a def holds runs later, if at all, through the def's var (`(def v f)`, `(def handlers {:k f})`). */
    const inside = ({ type, vs, h, plain }: Form, at: At) => {
        const named = namesEnd(h, plain, vs.length);
        const macro = record.macroDef(h, vs, at);
        const inner = {
            ...at,
            template: (at.template || type === "syn_quoting_lit") && type !== "unquoting_lit" && type !== "unquote_splicing_lit",
            later: at.later || (!!h && LATER.has(h.name)) || (at.held && (type === "anon_fn_lit" || (!!plain && FNS.has(plain)))),
            held: false,
            macro: at.macro || macro,
        };
        const holds = plain === "def" || plain === "defonce" || plain === "defmulti";
        const literal = type === "vec_lit" || type === "map_lit" || type === "set_lit";
        vs.forEach((x, j) => (!h || j > 0) && visit(x, { ...inner, held: (holds && j > 1) || (at.held && literal), data: at.data || (j > 0 && j < named) || (plain === "case" && j > 1 && j % 2 === 0 && j < vs.length - 1) }));
    };

    const visit = (n: number, at: At): void => {
        const form = formAt(n);
        if (form.plain === "comment") return;
        meta(n, at);
        if (form.type === "quoting_lit" || form.plain === "quote") return quote(form, at);
        record.atom(n, at);
        if (form.h && !at.data) record.head(form.h, form.vs, at);
        record.varsTaken(form, at);
        inside(form, at);
    };

    tops.forEach((x, top) => {
        if (top === skip) return;
        // A form that calls `eval` may build the code it evaluates of its quoted names.
        visit(x, { top, data: false, quoted: false, mention: false, template: false, later: false, held: false, macro: evalsIn(t, p, ns, x) });
    });
    return record.fx;
};
