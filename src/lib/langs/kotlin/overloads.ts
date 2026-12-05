import { childOfType, namedChildren, textOf, type Flat } from "../../engine/syntax.ts";
import type { Files } from "./files.ts";
import { mapAllOrNull } from "../../core/lists.ts";
import type { Core, KDecl, KFile, Level, Ty, Verdict } from "./model.ts";
import { argOf, hasTypeArgs, literalTypes, nullable, operatorOf, stripType, type Call } from "./nodes.ts";
import type { Param } from "./outline.ts";
import type { TypeSystem } from "./type-system.ts";

/** What a call may fill: the parameters, read in file `f`. A generic one fits at most "maybe"; one that inherits defaults (an override, an actual) may leave out a parameter it writes none for. */
type Signature = { f: KFile; params: readonly Param[]; generic: boolean; inheritsDefaults: boolean };

/** `typeArgs`: the type arguments' count (-1: none written); `ok`: false when the arguments can't be read as the compiler maps them. */
export type Args = { positional: number[]; named: Map<string, number>; lambda: number; spread: boolean; ok: boolean; typeArgs: number };

const meet = (a: Verdict, b: Verdict): Verdict => {
    if (a === "no" || b === "no") return "no";
    return a === "maybe" || b === "maybe" ? "maybe" : "sure";
};

/** Supertypes of a literal's type besides those it lists: a number, a character or a string is Serializable (and a java.lang.Object, if written). */
const LITERAL_SUPERS: ReadonlySet<string> = new Set(["Serializable", "java.io.Serializable", "Object", "Comparable"]);

/** `lit`: the types a literal may be, its own first. Surely its own type or Any; maybe another it may be or another supertype (an Int is Serializable); never another type. */
const literalFit = (lit: readonly string[], pt: Ty): Verdict => {
    if (pt.k !== "std" && pt.k !== "lib") return "no";
    if (pt.k === "std" && lit.includes(pt.name)) return pt.name === lit[0] || pt.name === "Any" ? "sure" : "maybe";
    return LITERAL_SUPERS.has(pt.name) ? "maybe" : "no";
};

export const argsOf = (t: Flat, call: Call): Args => {
    const read = call.args.map((a) => argOf(t, a));
    const positional = read.filter((a) => a.name === null);
    const named = new Map(read.flatMap(({ name, value }): [string, number][] => (name === null ? [] : [[name, value]])));
    const firstNamed = read.findIndex((a) => a.name !== null);
    // Kotlin allows a positional argument after named ones only in its own position; read none such.
    const positionalAfterNamed = firstNamed >= 0 && read.slice(firstNamed).some((a) => a.name === null);
    // `f(g<A, B>(x))`: tree-sitter reads the type arguments as two comparisons, so two arguments; the count isn't the compiler's.
    const ops = read.map(({ value }) => (value >= 0 && t.type[value] === "binary_expression" ? operatorOf(t, value) : ""));
    return {
        positional: positional.map((a) => a.value),
        named,
        lambda: call.lambda,
        spread: read.some((a) => a.spread),
        // `named` falls short when a name is given twice.
        ok: named.size === read.length - positional.length && !positionalAfterNamed && !(ops.includes("<") && ops.includes(">")),
        typeArgs: call.typeArgs >= 0 ? namedChildren(t, call.typeArgs).length : -1,
    };
};

/** In the order `mapArgs` maps them. */
const argValues = (args: Args): number[] => [...args.positional, ...args.named.values(), ...(args.lambda >= 0 ? [args.lambda] : [])];

/** The parameter each argument fills, as Kotlin maps them: positional ones in order (a vararg takes the rest), named ones by name, the trailing lambda the last; null when they can't. */
const mapArgs = (args: Args, ps: readonly Param[]): number[] | null => {
    const vararg = ps.findIndex((p) => p.vararg);
    const positional = args.positional.map((_, n) => (vararg >= 0 && n >= vararg ? vararg : n));
    if (positional.some((j) => j >= ps.length)) return null;
    const used = new Set(positional);
    const named = [...args.named.keys()].map((name) => ps.findIndex((p) => p.name === name));
    if (named.some((j, k) => j < 0 || used.has(j) || named.indexOf(j) !== k)) return null;
    const lambda = args.lambda >= 0 ? [ps.length - 1] : [];
    if (lambda.some((j) => j < 0 || used.has(j) || named.includes(j))) return null;
    return [...positional, ...named, ...lambda];
};

type Shape = { k: KDecl; key: string; varargs: boolean; defaults: number; generic: boolean };

export type Overloads = ReturnType<typeof createOverloads>;

export const createOverloads = (fx: Files, types: TypeSystem, core: Pick<Core, "typeOf">) => {
    /** An override takes defaults from what it overrides, an actual from its expect. */
    const inheritsDefaults = (k: KDecl): boolean => k.d.mods.has("override") || fx.mppOf(k) === "actual";

    /** "no" when the arguments can't fill its parameters or a literal can't be a parameter's type; "sure" when each argument's known type fits. */
    const verdictOf = (f: KFile, args: Args, k: KDecl): Verdict => {
        // Type arguments written: only a declaration with that many type parameters takes them (a constructor, its class's).
        if (args.typeArgs >= 0 && args.typeArgs !== (k.d.kind === "ctor" ? (fx.ctorClass(k)?.d.typeParams.length ?? -1) : k.d.typeParams.length)) return "no";
        return paramsFit(f, args, { f: k.f, params: k.d.params, generic: k.d.typeParams.length > 0, inheritsDefaults: inheritsDefaults(k) });
    };

    const paramsFit = (f: KFile, args: Args, sig: Signature): Verdict => {
        if (!args.ok) return "maybe";
        const ps = sig.params;
        const map = mapArgs(args, ps);
        if (!map) return "no";
        const used = new Set(map);
        const unfilled = ps.some((p, j) => !used.has(j) && !p.def && !p.vararg);
        if (unfilled && !sig.inheritsDefaults) return "no";
        const values = argValues(args);
        const fitted = mapAllOrNull(
            map.map((j, i) => ({ v: values[i], p: ps[j] })),
            ({ v, p }) => {
                const fit = fits(f, v, sig.f, p);
                return fit === "no" ? null : fit;
            }
        );
        if (fitted === null) return "no";
        return !args.spread && !sig.generic && !unfilled && fitted.every((fit) => fit === "sure") ? "sure" : "maybe";
    };

    const fits = (f: KFile, v: number, pf: KFile, p: Param): Verdict => {
        const t = f.t;
        const vt = t.type[v === -1 ? 0 : v];
        const ptNode = stripType(pf.t, p.type);
        if (ptNode < 0) return "maybe";
        if (vt === "annotated_lambda" || vt === "lambda_literal") return lambdaFits(f, vt === "annotated_lambda" ? childOfType(t, v, "lambda_literal") : v, pf, p, ptNode);
        const lit = v >= 0 ? literalTypes(t, v) : null;
        if (pf.t.type[ptNode] === "function_type") return lit ? "no" : "maybe";
        const pt = types.resolveType(pf, p.type);
        if (!pt || pt.k === "param") return "maybe";
        if (vt === "identifier" && textOf(t, v) === "null") return nullable(pf.t, p.type) ? "sure" : "no";
        // `Box<Base>` takes a `Box<Derived>` or not: the argument's type arguments aren't known.
        if (!lit && hasTypeArgs(pf.t, p.type)) return "maybe";
        if (lit) return literalFit(lit, pt);
        const at = core.typeOf(f, v);
        return at && pt.k !== "lib" ? typeFits(at, pt) : "maybe";
    };

    /** A class no lambda can be (no SAM conversion: not an interface) takes none; a function type, one naming exactly its parameters, or naming none when it takes one or none (`it`). */
    const lambdaFits = (f: KFile, lam: number, pf: KFile, p: Param, ptNode: number): Verdict => {
        if (pf.t.type[ptNode] !== "function_type") {
            const r = types.resolveType(pf, p.type);
            return r?.k === "class" && r.c.d.kind === "class" && !r.c.d.mods.has("fun") ? "no" : "maybe";
        }
        const ftp = childOfType(pf.t, ptNode, "function_type_parameters");
        const arity = ftp >= 0 ? namedChildren(pf.t, ftp).length : -1;
        if (arity < 0) return "maybe";
        const lp = lam >= 0 ? childOfType(f.t, lam, "lambda_parameters") : -1;
        const written = lp >= 0 ? namedChildren(f.t, lp).length : -1;
        const mismatched = written >= 0 ? written !== arity : arity > 1;
        return mismatched ? "no" : "maybe";
    };

    const typeFits = (at: Ty, pt: Ty): Verdict => {
        if (at.nullable && !pt.nullable) return "maybe";
        if (pt.k === "std") return pt.name === "Any" || (at.k === "std" && at.name === pt.name) ? "sure" : "maybe";
        return pt.k === "class" && at.k === "class" && types.isSubclass(at.c, pt.c) === true ? "sure" : "maybe";
    };

    /** Candidates with an `expect` declaration dropped where its `actual` is one the place links to (a platform's code calls the `actual`). */
    const actualsOver = (f: KFile, ks: KDecl[]): KDecl[] => {
        const actuals = ks.filter((k) => fx.mppOf(k) === "actual" && fx.linkable(f, k));
        if (actuals.length === 0) return ks;
        // An expect's signature: its parameters' and receiver's types; one not known matches no actual.
        const sig = (k: KDecl): string | null => {
            const keys = [...k.d.params.map((p) => `${p.vararg ? "*" : ""}${types.typeKeyOf(k, p.type)}`), k.d.receiver >= 0 ? `recv:${types.typeKeyOf(k, k.d.receiver)}` : "-"];
            return keys.some((x) => x.includes("?unknown")) ? null : `${k.d.kind}:${k.d.name}:${keys.join("|")}`;
        };
        const covered = new Set(actuals.map(sig).filter((x): x is string => x !== null));
        return ks.filter((k) => {
            if (fx.mppOf(k) !== "expect") return true;
            const s = sig(k);
            return s === null || !covered.has(s);
        });
    };

    /** A candidate's parameter and receiver types as one key, and its shape; null when a type isn't known, the key isn't `shared`, or it may inherit a default. */
    const shapeOf = (args: Args, k: KDecl, shared: string | null): Shape | null => {
        const ps = k.d.params;
        const map = mapArgs(args, ps);
        if (!map) return null;
        const keys = [...map.map((j) => types.typeKeyOf(k, ps[j].type)), ...(k.d.receiver >= 0 ? [`recv:${types.typeKeyOf(k, k.d.receiver)}`] : [])];
        if (keys.some((x) => x.includes("?unknown"))) return null;
        const key = keys.join("|");
        if (shared !== null && key !== shared) return null;
        const used = new Set(map);
        if (inheritsDefaults(k) && ps.some((p, j) => !used.has(j) && !p.def && !p.vararg)) return null;
        return { k, key, varargs: ps.some((p) => p.vararg), defaults: ps.filter((p, j) => p.def && !used.has(j)).length, generic: k.d.typeParams.length > 0 };
    };

    const notWorse = (a: Shape, b: Shape) => (a.varargs !== b.varargs ? !a.varargs : a.defaults <= b.defaults);
    const best = (pool: readonly Shape[]): KDecl | null => {
        const m = pool.reduce<Shape | null>((m, x) => (!m || notWorse(x, m) ? x : m), null);
        return m && !pool.some((o) => o !== m && notWorse(o, m)) ? m.k : null;
    };

    /**
     * Of candidates that all may apply, the one Kotlin picks when they give every argument the same parameter type (a
     * vararg's element type) and the same receiver type, as kotlinc's overload resolver does: by shape, one with no
     * vararg over those with one, then the one using the fewest defaults; failing a single one, among those with no
     * type parameters when generic ones compete, by shape again. Null when types differ (which is more specific is a
     * matter of subtypes) or none is left alone.
     */
    const bestOf = (args: Args, ks: readonly KDecl[]): KDecl | null => {
        if (!args.ok || args.spread) return null;
        const [head, ...tail] = ks;
        const first = head && shapeOf(args, head, null);
        const rest = first && mapAllOrNull(tail, (k) => shapeOf(args, k, first.key));
        if (!first || !rest) return null;
        const all = [first, ...rest];
        const byShape = best(all);
        if (byShape) return byShape;
        const plain = all.filter((x) => !x.generic);
        return plain.length > 0 && plain.length < all.length ? best(plain) : null;
    };

    /**
     * The one candidate a call takes from levels in order: the first level with a candidate that may apply holds
     * exactly one, and it surely applies, or no level after it, known in full, has one of the name.
     */
    const pick = (f: KFile, args: Args, levels: readonly Level[]): KDecl | null => {
        const applies = (L: Level, k: KDecl): Verdict => meet(verdictOf(f, args, k), L.fit?.get(k.d) ?? "sure");
        const fromLevel = (i: number): KDecl | null => {
            const L = levels[i];
            if (!L || L.unknown || L.hidden?.some((k) => verdictOf(f, args, k) !== "no")) return null;
            const live = actualsOver(f, L.cands)
                .map((k) => ({ k, v: applies(L, k) }))
                .filter((x) => x.v !== "no");
            if (live.length === 0) return L.weak ? null : fromLevel(i + 1);
            const chosen = live.length > 1 ? bestOf(args, live.map((x) => x.k)) : live[0].k;
            const one = live.find((x) => x.k === chosen);
            if (!one) return null;
            if (one.v === "sure") return one.k;
            // One that only may apply wins when nothing after it may.
            if (L.weak || levels.slice(i + 1).some((M) => M.unknown || M.weak || [...M.cands, ...(M.hidden ?? [])].some((k) => applies(M, k) !== "no"))) return null;
            return one.k;
        };
        return fromLevel(0);
    };

    return { verdictOf, paramsFit, pick };
};
