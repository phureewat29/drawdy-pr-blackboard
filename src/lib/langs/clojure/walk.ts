import { lookup } from "../../core/maps.ts";
import { children, subtree, type Flat } from "../../engine/syntax.ts";
import { bindingOf, type Binding } from "./bindings.ts";
import { SPECIAL, type Shape } from "./core.ts";
import { branchOf, formsOf, isInterop, nameNode, plainName, symOf, valuesOf, type Platform, type Sym } from "./forms.ts";
import { inMacro, isLocal, withLocals, type Cx } from "./locals.ts";
import type { Outline } from "./outline.ts";
import { each, SHAPES, type Walker } from "./shapes.ts";

/** `hidden`: inside a form whose head may be a macro of unknown meaning, which may bind the name. `top`: its top-level form's index. */
export type Use = { name: string; how: "call" | "value" | "import"; hidden: boolean; shown: boolean; top: number; at: number } & ({ ns: string; mode: "refer" } | { ns: string | null; mode: CodeMode });

export type CodeMode = "code" | "syntax" | "var" | "class";

export type Classify = (sym: Sym, top: number, at: number) => Shape;

/** By name node; null where the symbol names no var (a local, a binding, a quoted name). */
export type Uses = Map<number, Use | null>;

/** The names `#(…)` binds. */
const ANON = ["%", "%&", ...Array.from({ length: 20 }, (_, i) => `%${i + 1}`)];

/** A syntax quote reads each of their own forms. */
const QUOTED_COLLECTIONS: ReadonlySet<string> = new Set(["list_lit", "vec_lit", "map_lit", "set_lit", "anon_fn_lit", "ns_map_lit"]);
/** A syntax quote reads their one inner form. */
const QUOTED_WRAPPERS: ReadonlySet<string> = new Set(["syn_quoting_lit", "derefing_lit", "var_quoting_lit", "tagged_or_ctor_lit", "quoting_lit"]);

/** `-1` holds the place of the value a threading macro puts in. */
const threaded = (vs: readonly number[], thread?: "first" | "last"): readonly number[] => {
    if (thread === "first") return [vs[0], -1, ...vs.slice(1)];
    return thread === "last" ? [...vs, -1] : vs;
};

const firstOf = (t: Flat, n: number) => valuesOf(t, n)[0] ?? -1;

type Syntax = (w: Walker, n: number, cx: Cx, quoted: boolean) => void;

/** A syntax quote's forms by node type: `~x` is code again; any other form, its quoted forms. */
const SYNTAX = lookup<Syntax>({
    sym_lit: (w, n, cx, quoted) => {
        const s = symOf(w.t, n);
        return quoted || (s?.ns === null && (s.name.endsWith("#") || SPECIAL.has(s.name) || isInterop(s.name))) ? w.none(n) : w.use(n, cx, "value", "syntax");
    },
    unquoting_lit: (w, n, cx) => w.code(firstOf(w.t, n), cx),
    unquote_splicing_lit: (w, n, cx) => w.code(firstOf(w.t, n), cx),
    read_cond_lit: (w, n, cx, quoted) => syntax(w, branchOf(w.t, n, w.p), cx, quoted),
});

const quotedForms = (w: Walker, n: number): number[] => {
    if (QUOTED_COLLECTIONS.has(w.t.type[n])) return w.forms(n);
    return QUOTED_WRAPPERS.has(w.t.type[n]) ? [firstOf(w.t, n)] : [];
};

const inQuote: Syntax = (w, n, cx, quoted) => quotedForms(w, n).forEach((x) => syntax(w, x, cx, quoted || w.t.type[n] === "quoting_lit"));

const syntax: Syntax = (w, n, cx, quoted) => (SYNTAX(w.t.type[n]) ?? inQuote)(w, n, cx, quoted);

type Code = (w: Walker, n: number, cx: Cx) => void;

const eachForm: Code = (w, n, cx) => each(w, w.forms(n), cx);
const inner: Code = (w, n, cx) => w.code(firstOf(w.t, n), cx);

const CODE = lookup<Code>({
    sym_lit: (w, n, cx) => {
        const s = symOf(w.t, n);
        return s?.ns === null && (isLocal(cx, s.name) || isInterop(s.name) || SPECIAL.has(s.name)) ? w.none(n) : w.use(n, cx, "value", "code");
    },
    list_lit: (w, n, cx) => w.list(w.forms(n), cx),
    anon_fn_lit: (w, n, cx) => w.list(w.forms(n), withLocals(cx, ANON)),
    vec_lit: eachForm,
    map_lit: eachForm,
    set_lit: eachForm,
    ns_map_lit: eachForm,
    syn_quoting_lit: (w, n, cx) => syntax(w, firstOf(w.t, n), cx, false),
    var_quoting_lit: (w, n, cx) => {
        const x = firstOf(w.t, n);
        return w.t.type[x] === "sym_lit" ? w.use(x, cx, "value", "var") : w.mute(x);
    },
    derefing_lit: inner,
    unquoting_lit: inner,
    unquote_splicing_lit: inner,
    tagged_or_ctor_lit: (w, n, cx) => {
        // `#js {…}` is a JavaScript object of code; another tag's reader may read its form any way.
        const tag = children(w.t, n).findLast((c) => w.t.field[c] === "tag") ?? -1;
        w.code(firstOf(w.t, n), plainName(w.t, tag) === "js" ? cx : inMacro(cx));
    },
    read_cond_lit: (w, n, cx) => w.code(branchOf(w.t, n, w.p), cx),
    splicing_read_cond_lit: (w, n, cx) => {
        const b = branchOf(w.t, n, w.p);
        if (b >= 0) each(w, w.forms(b), cx);
    },
});

/** Literals; `'quoted` forms, `#=`, metadata: no code to read. */
const noCode: Code = (w, n) => w.mute(n);

const recorder = (t: Flat) => {
    const uses: Uses = new Map();
    const set = (n: number, u: Use | null) => {
        const at = nameNode(t, n);
        if (at >= 0) uses.set(at, u);
    };
    const none = (n: number) => set(n, null);
    const mute = (n: number | undefined) => {
        if (n === undefined || n < 0) return;
        subtree(t, n)
            .filter((x) => t.type[x] === "sym_name")
            .forEach((x) => uses.set(x, null));
    };
    const use = (n: number, cx: Cx, how: Use["how"], mode: CodeMode) => {
        const s = symOf(t, n);
        if (s) set(n, s.ns === null && SPECIAL.has(s.name) ? null : { ns: s.ns, name: s.name, how, mode, hidden: cx.hidden, shown: cx.shown, top: cx.top, at: t.start[n] });
    };
    return { uses, set, none, mute, use };
};

/** A symbol in a syntax quote is read when the reader reads it, never as a local. */
export const walkUses = (t: Flat, p: Platform, o: Outline, classify: Classify): Uses => {
    const { uses, set, none, mute, use } = recorder(t);
    const fs = (n: number) => formsOf(t, n, p);
    const declare = (n: number): Binding => {
        const b = bindingOf(t, p, n);
        b.symbols.forEach(none);
        b.data.forEach(mute);
        return b;
    };
    const form = (shape: Shape, vs: readonly number[], cx: Cx) => SHAPES[shape](w, vs.slice(1), cx, vs[0]);

    const list = (vs: readonly number[], cx: Cx, thread?: "first" | "last") => {
        const s = symOf(t, vs[0] ?? -1);
        if (!s) return each(w, vs, cx);
        const ws = threaded(vs, thread);
        // A special form comes before any local or var of its name.
        const special = s.ns === null ? SPECIAL.get(s.name) : undefined;
        if (special) {
            none(vs[0]);
            return form(special, ws, cx);
        }
        if (s.ns === null && (isLocal(cx, s.name) || isInterop(s.name))) {
            // `Foo.`: the class a record, type or interface of the file makes, unless a local has the name.
            const ctor = !isLocal(cx, s.name) && /^[^.]+\.$/.test(s.name) ? s.name.slice(0, -1) : null;
            set(vs[0], ctor !== null && !isLocal(cx, ctor) ? { ns: null, name: ctor, how: "call", mode: "class", hidden: cx.hidden, shown: cx.shown, top: cx.top, at: t.start[vs[0]] } : null);
            return each(w, vs.slice(1), cx);
        }
        use(vs[0], cx, "call", "code");
        form(classify(s, cx.top, t.start[vs[0]]), ws, cx);
    };

    const code = (n: number, cx: Cx): void => (CODE(t.type[n]) ?? noCode)(w, n, cx);

    const w: Walker = { t, p, forms: fs, classify, code, list, use, none, mute, declare };

    o.tops.forEach((top, i) => {
        if (i < o.end && i !== o.nsTop) return code(top, { locals: null, hidden: false, shown: false, top: i });
        mute(top);
        if (i !== o.nsTop) return;
        [...(o.ns?.refers.values() ?? [])]
            .filter((r) => r.node >= 0)
            .forEach((r) => uses.set(r.node, { ns: r.ns, name: r.name, how: "import", mode: "refer", hidden: false, shown: false, top: i, at: t.start[r.node] }));
    });
    return uses;
};
