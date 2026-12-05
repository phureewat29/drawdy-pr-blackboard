import type { Flat } from "../../engine/syntax.ts";
import { chunk } from "../../../vendor/es-toolkit.ts";
import type { Binding } from "./bindings.ts";
import type { Shape } from "./core.ts";
import { isInterop, kwName, plainName, symOf, type Platform } from "./forms.ts";
import { inMacro, inShownMacro, isLocal, withLocals, type Cx } from "./locals.ts";
import type { Classify, CodeMode, Use } from "./walk.ts";

export type Walker = {
    t: Flat;
    p: Platform;
    forms: (n: number) => number[];
    classify: Classify;
    code: (n: number, cx: Cx) => void;
    /** A threading macro's step reads the value it gets in its place, first or last. */
    list: (vs: readonly number[], cx: Cx, thread?: "first" | "last") => void;
    use: (n: number, cx: Cx, how: Use["how"], mode: CodeMode) => void;
    /** Records a symbol as naming no var. */
    none: (n: number) => void;
    /** Records every symbol in a form as naming no var. */
    mute: (n: number | undefined) => void;
    /** Its symbols recorded as naming no var. */
    declare: (n: number) => Binding;
};

/** `args`: the forms after the head. */
type Read = (w: Walker, args: readonly number[], cx: Cx, head: number) => void;

/** A value threaded into these stays code. */
const EVALUATES = new Set<Shape>(["call", "thread", "steps", "as->", "case", "try"]);

export const each = (w: Walker, xs: readonly number[], cx: Cx) => xs.forEach((x) => w.code(x, cx));

const bindIn = (w: Walker, n: number | undefined, cx: Cx): Cx => {
    if (n === undefined) return cx;
    const b = w.declare(n);
    const inner = withLocals(cx, b.names);
    b.later.forEach((x) => {
        const defaulted = b.defaults.get(x);
        w.code(x, defaulted === undefined ? inner : withLocals(cx, b.names.filter((m) => m !== defaulted)));
    });
    return inner;
};

/** `[b e b e]`, each value seen by the names bound before it. */
const pairs = (w: Walker, vec: number, cx: Cx): Cx =>
    chunk(w.forms(vec), 2).reduce((inner, [b, e]) => {
        if (e !== undefined) w.code(e, inner);
        return bindIn(w, b, inner);
    }, cx);

/** A form whose first form isn't a binding vector reads as unknown. */
const withVector = (w: Walker, args: readonly number[], cx: Cx, read: (vec: number) => Cx) => (w.t.type[args[0]] === "vec_lit" ? each(w, args.slice(1), read(args[0])) : each(w, args, inMacro(cx)));

/** `[params] body…` or `([params] body…)…`; a trailing attribute map is metadata, left to `effects.ts`. */
const sigs = (w: Walker, forms: readonly number[], cx: Cx) => {
    const { t } = w;
    if (t.type[forms[0]] === "vec_lit") return each(w, forms.slice(1), bindIn(w, forms[0], cx));
    forms.forEach((f) => {
        const vs = t.type[f] === "list_lit" ? w.forms(f) : [];
        if (t.type[vs[0]] === "vec_lit") return each(w, vs.slice(1), bindIn(w, vs[0], cx));
        if (t.type[f] !== "map_lit") w.code(f, inMacro(cx));
    });
};

/** Past the `:- schema` pairs from `i`, each schema read as code. */
const schemasFrom = (w: Walker, args: readonly number[], i: number, cx: Cx): number => {
    if (kwName(w.t, args[i]) !== "-") return i;
    if (args[i + 1] !== undefined) w.code(args[i + 1], cx);
    return schemasFrom(w, args, i + 2, cx);
};

/** `(fn name? sigs)`: the name is a local of its bodies; a `:- schema` before the parameters is code. */
const fnForm = (w: Walker, args: readonly number[], cx: Cx) => {
    const { t } = w;
    const i = schemasFrom(w, args, 0, cx);
    if (t.type[args[i]] !== "sym_lit") return sigs(w, args.slice(i), cx);
    const name = plainName(t, args[i]);
    w.none(args[i]);
    const body = schemasFrom(w, args, i + 1, cx);
    sigs(w, args.slice(body), name === null ? cx : withLocals(cx, [name]));
};

const method = (w: Walker, n: number, cx: Cx) => {
    const vs = w.forms(n);
    w.mute(vs[0]);
    sigs(w, vs.slice(1), cx);
};

/** Protocols and interfaces (code), options, and methods `(m [this args] body)` whose bodies see `fields`. */
const specs = (w: Walker, forms: readonly number[], cx: Cx, fields: readonly string[]) => {
    const read = (i: number): void => {
        if (i >= forms.length) return;
        const type = w.t.type[forms[i]];
        if (type === "kwd_lit") {
            w.mute(forms[i + 1]);
            return read(i + 2);
        }
        if (type === "list_lit") method(w, forms[i], withLocals(cx, fields));
        else w.code(forms[i], cx);
        return read(i + 1);
    };
    read(0);
};

/** `(catch Class e body…)`, `(finally body…)`, or code. */
const tryPart = (w: Walker, x: number, cx: Cx): void => {
    const xs = w.t.type[x] === "list_lit" ? w.forms(x) : [];
    const head = plainName(w.t, xs[0]);
    if (head === "catch") {
        w.none(xs[0]);
        w.mute(xs[1]);
        return each(w, xs.slice(3), bindIn(w, xs[2], cx));
    }
    if (head !== "finally") return w.code(x, cx);
    w.none(xs[0]);
    each(w, xs.slice(1), cx);
};

/** Past a `defn`'s docstring, attribute maps and `:- schema` pairs from `i`, each schema read as code. */
const defnSigsFrom = (w: Walker, args: readonly number[], i: number, cx: Cx): number => {
    if (kwName(w.t, args[i]) === "-") {
        w.code(args[i + 1] ?? -1, cx);
        return defnSigsFrom(w, args, i + 2, cx);
    }
    return w.t.type[args[i]] === "str_lit" || w.t.type[args[i]] === "map_lit" ? defnSigsFrom(w, args, i + 1, cx) : i;
};

/**
 * `->`, `->>` put the value as written into each step (`asWritten`), so a step that may take it as other than code (a
 * binding, a macro's form) holds all of it; `some->`, `cond->` and `doto` bind it to a local first.
 */
const threading = (w: Walker, args: readonly number[], cx: Cx, head: number, asWritten: boolean) => {
    const { t } = w;
    const risky =
        asWritten &&
        args.slice(1).some((x) => {
            const h = t.type[x] === "list_lit" ? (w.forms(x)[0] ?? -1) : x;
            const s = symOf(t, h);
            return !!s && !(s.ns === null && (isLocal(cx, s.name) || isInterop(s.name))) && !EVALUATES.has(w.classify(s, cx.top, t.start[h]));
        });
    const inner = risky ? inMacro(cx) : cx;
    const name = symOf(t, head)?.name ?? "";
    const place = name.endsWith(">>") ? "last" : "first";
    w.code(args[0] ?? -1, inner);
    // Each step reads the value it gets first (last for `->>`): `(as-> v name …)` binds `name`, `(case v k …)` reads `k` as a constant; `cond->` has a test before each.
    args.slice(1).forEach((x, i) => ((name.startsWith("cond") && i % 2 === 0) || t.type[x] !== "list_lit" ? w.code(x, inner) : w.list(w.forms(x), inner, place)));
};

export const SHAPES: { readonly [S in Shape]: Read } = {
    call: (w, args, cx) => each(w, args, cx),
    macro: (w, args, cx) => each(w, args, inShownMacro(cx)),
    unknown: (w, args, cx) => each(w, args, inMacro(cx)),
    skip: (w, args) => args.forEach(w.mute),
    var: (w, args, cx) => (w.t.type[args[0]] === "sym_lit" ? w.use(args[0], cx, "value", "var") : w.mute(args[0])),
    def: (w, args, cx) => {
        w.mute(args[0]);
        each(w, args.slice(1), cx);
    },
    // `(defmulti name doc? attrs? dispatch-fn options…)`: the attribute map is metadata, left to `effects.ts`.
    defmulti: (w, args, cx) => {
        const dispatch = args.findIndex((x, i) => i > 0 && w.t.type[x] !== "str_lit" && w.t.type[x] !== "map_lit");
        w.mute(args[0]);
        each(w, dispatch < 0 ? [] : args.slice(dispatch), cx);
    },
    // `(defn name doc? attrs? :- schema? sigs)`: the name is the var, no local; the attribute map is metadata, left to `effects.ts`.
    defn: (w, args, cx) => {
        w.mute(args[0]);
        sigs(w, args.slice(defnSigsFrom(w, args, 1, cx)), cx);
    },
    defmethod: (w, args, cx) => {
        w.mute(args[0]);
        each(w, args.slice(1, 2), cx);
        fnForm(w, args.slice(2), cx);
    },
    fn: (w, args, cx) => fnForm(w, args, cx),
    let: (w, args, cx) => withVector(w, args, cx, (vec) => pairs(w, vec, cx)),
    // `(if-let [b e] then else)`: the else branch doesn't see the binding.
    "if-let": (w, args, cx) => {
        if (w.t.type[args[0]] !== "vec_lit") return each(w, args, inMacro(cx));
        w.code(args[1] ?? -1, pairs(w, args[0], cx));
        each(w, args.slice(2), cx);
    },
    // `(binding [var value …] body)`: each var as `var` reads it, never a local.
    binding: (w, args, cx) =>
        withVector(w, args, cx, (vec) => {
            w.forms(vec).forEach((x, i) => {
                if (i % 2) return w.code(x, cx);
                if (w.t.type[x] === "sym_lit") return w.use(x, cx, "value", "var");
                w.code(x, inMacro(cx));
            });
            return cx;
        }),
    // `(for [b coll :let [b e] :when test …] body)`.
    for: (w, args, cx) =>
        withVector(w, args, cx, (vec) =>
            chunk(w.forms(vec), 2).reduce((inner, [b, e]) => {
                const k = kwName(w.t, b);
                if (k === "let") return e !== undefined && w.t.type[e] === "vec_lit" ? pairs(w, e, inner) : inner;
                if (e !== undefined) w.code(e, inner);
                return k === null ? bindIn(w, b, inner) : inner;
            }, cx)
        ),
    // `(letfn [(f [x] body)…] body)`: each function sees them all.
    letfn: (w, args, cx) =>
        withVector(w, args, cx, (vec) => {
            const fns = w.forms(vec).filter((x) => w.t.type[x] === "list_lit");
            const inner = withLocals(
                cx,
                fns.flatMap((f) => {
                    const head = w.forms(f)[0];
                    if (head !== undefined) w.none(head);
                    return plainName(w.t, head) ?? [];
                })
            );
            fns.forEach((f) => sigs(w, w.forms(f).slice(1), inner));
            return inner;
        }),
    // `(case e const result … default?)`: the constants are no code.
    case: (w, args, cx) => {
        each(w, args.slice(0, 1), cx);
        args.slice(1).forEach((x, i, rest) => (i % 2 || i === rest.length - 1 ? w.code(x, cx) : w.mute(x)));
    },
    try: (w, args, cx) => args.forEach((x) => tryPart(w, x, cx)),
    "as->": (w, args, cx) => {
        each(w, args.slice(0, 1), cx);
        each(w, args.slice(2), bindIn(w, args[1], cx));
    },
    "this-as": (w, args, cx) => each(w, args.slice(1), bindIn(w, args[0], cx)),
    // `(are [x y] expr args…)`: the template's names are its own.
    are: (w, args, cx) => {
        w.code(args[1] ?? -1, bindIn(w, args[0], cx));
        each(w, args.slice(2), cx);
    },
    deftype: (w, args, cx) => {
        w.mute(args[0]);
        const fields = args[1] === undefined ? [] : w.declare(args[1]).names;
        specs(w, args.slice(2), cx, fields);
    },
    extend: (w, args, cx) => {
        each(w, args.slice(0, 1), cx);
        specs(w, args.slice(1), cx, []);
    },
    // `(proxy [classes] [args] (method [params] body)…)`: each body sees `this`.
    proxy: (w, args, cx) => {
        w.mute(args[0]);
        each(w, args.slice(1, 2), cx);
        specs(w, args.slice(2), cx, ["this"]);
    },
    thread: (w, args, cx, head) => threading(w, args, cx, head, true),
    steps: (w, args, cx, head) => threading(w, args, cx, head, false),
    // A REPL's scratch, which never runs.
    comment: (w, args) => args.forEach(w.mute),
};
