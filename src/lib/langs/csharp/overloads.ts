/**
 * Which method or constructor typed arguments reach (C# spec 12.6.4, 12.8.10), decided only where no judgement of
 * types can go wrong. Overload resolution keeps the applicable methods of the most derived type that has any, then
 * picks the better one; the better-member rules (conversions, handlers, priorities) are never applied here. A call
 * links in two ways only:
 *
 * - The first level of the lookup with an applicable method holds exactly one that surely applies, every other there
 *   surely not: one candidate needs no better-member rule, and no extension method answers a call that has an
 *   applicable method.
 * - A bare name or `base.` (which no extension method answers), the lookup complete: every method of the name but one
 *   surely doesn't apply.
 *
 * A method surely doesn't apply only by counts, names and `ref` kinds, or by types known exactly (`fits`). The line
 * goes to the most derived override along the receiver's type.
 */

import { takeWhile } from "../../../vendor/es-toolkit.ts";
import { firstResult } from "../../core/lists.ts";
import { child, childOfType, closest, textOf, type Flat } from "../../engine/syntax.ts";
import type { Unit } from "../../engine/pack.ts";
import { membersOf, PROJECT_WIDE, type CFile, type CMember, type CType } from "./files.ts";
import { typesAround, type Lookup } from "./members.ts";
import { arityOf, bare, hasModifier, typeArgs, typeParams, type ArgMod, type Param } from "./nodes.ts";
import { differ, fits, identical, staticType, UNTYPED, type Fit, type SType } from "./static-types.ts";

/** `anyOut`: `out var x` and `out _` take any type. `handler`: an interpolated string may go to a `ref` handler parameter without `ref`. */
export type ArgT = { type: SType; mod: ArgMod; name: string | null; anyOut: boolean; handler: boolean };

const isDynamic = (a: ArgT): boolean => a.type.k === "keyword" && a.type.name === "dynamic";

const paramType = (m: CMember, p: Param): SType => (p.type >= 0 ? staticType(m.owner.file, p.type) : UNTYPED);

/** `elem`: the argument is one of an expanded `params` parameter's elements. */
type ArgParam = { a: ArgT; p: Param; elem: boolean };

const slotOf = (a: ArgT, k: number, ps: readonly Param[], expanded: boolean): number => {
    if (a.name !== null) return ps.findIndex((p) => p.name === a.name);
    return expanded && k >= ps.length - 1 ? ps.length - 1 : k;
};

/** Each argument's corresponding parameter, in a method's normal or expanded form (C# spec 12.6.2.2, 12.6.4.2); null when they don't match. */
const corresponding = (args: readonly ArgT[], ps: readonly Param[], expanded: boolean): ArgParam[] | null => {
    const last = ps.length - 1;
    const slots = args.map((a, k) => slotOf(a, k, ps, expanded));
    if (slots.some((j) => j < 0 || j > last)) return null;
    // One argument to a parameter, but any positional ones to an expanded `params` one.
    if (slots.some((j, k) => slots.indexOf(j) !== k && !(expanded && j === last && args[k].name === null))) return null;
    if (ps.some((p, j) => !slots.includes(j) && !p.optional && !(expanded && j === last))) return null;
    return args.map((a, k) => ({ a, p: ps[slots[k]], elem: expanded && slots[k] === last }));
};

/** Whether a type is a COM interface's: its methods take `ref` arguments without `ref`. */
const comImport = (T: CType): boolean => /\bComImport\b/.test(T.file.t.text.slice(T.file.t.start[T.node], T.file.t.start[child(T.file.t, T.node, "name")]));

const elementOf = (s: SType): SType => (s.k === "array" && s.rank === 1 ? s.elem : UNTYPED);

const argFits = (m: CMember, { a, p, elem }: ArgParam): Fit => {
    const mode = p.mode;
    if ((a.mod === "out") !== (mode === "out")) return "no";
    if (a.mod === "ref" && mode === "") return "no";
    if (a.mod === "in" && (mode === "" || mode === "ref")) return "no";
    if (a.mod === "" && mode === "ref") return a.handler || comImport(m.owner) ? "maybe" : "no";
    if (a.anyOut) return "yes";
    const want = elem ? elementOf(paramType(m, p)) : paramType(m, p);
    if (a.mod === "") return fits(a.type, want);
    // A variable passed by reference: its type is the parameter's (`ref` to an `in` parameter only from C# 12).
    if (a.mod === "ref" && mode === "in") return "maybe";
    if (identical(a.type, want)) return "yes";
    return differ(a.type, want) ? "no" : "maybe";
};

/** The type arguments a call writes: how many, and whether each is surely no ref struct, which only a type parameter that `allows ref struct` takes (C# 13). */
type TypeArgs = { count: number; plain: boolean };

const NO_TYPE_ARGS: TypeArgs = { count: 0, plain: true };

export const typeArgsOf = (cf: CFile, gen: number): TypeArgs => {
    if (gen < 0) return NO_TYPE_ARGS;
    const plain = typeArgs(cf.t, gen).every((a) => {
        const s = staticType(cf, a);
        return s.k === "prim" || s.k === "keyword" || s.k === "array" || s.k === "nullable" || (s.k === "type" && !s.t.refStruct);
    });
    return { count: arityOf(cf.t, gen), plain };
};

/**
 * Whether a generic method's type arguments may be found: given, unless a constraint (never judged here) may refuse a
 * written one or a ref struct's, which leaves the call to an extension method; inferred (C# spec 12.6.3), never for
 * sure, and never for a type parameter no parameter's type names.
 */
const typeArgsFit = (m: CMember, targs: TypeArgs): Fit => {
    if (m.arity === 0) return targs.count === 0 ? "yes" : "no";
    const t = m.owner.file.t;
    if (targs.count > 0 && m.arity !== targs.count) return "no";
    if (targs.count > 0) return !targs.plain || childOfType(t, m.node, "type_parameter_constraints_clause") >= 0 ? "maybe" : "yes";
    const written = m.params.map((p) => (p.type >= 0 ? textOf(t, p.type) : ""));
    if (written.some((x) => x.includes("\\"))) return "maybe";
    const named = new Set(written.flatMap((x) => (x.match(/@?[\p{L}\p{Nl}_][\p{L}\p{Nl}\p{Nd}\p{Mn}\p{Mc}\p{Pc}\p{Cf}]*/gu) ?? []).map(bare)));
    return typeParams(t, m.node).every((v) => named.has(v)) ? "maybe" : "no";
};

const formFit = (m: CMember, matched: readonly ArgParam[]): Fit => {
    const fs = matched.map((x) => argFits(m, x));
    if (fs.includes("no")) return "no";
    return fs.includes("maybe") ? "maybe" : "yes";
};

const applicable = (m: CMember, args: readonly ArgT[], targs: TypeArgs): Fit => {
    const generic = typeArgsFit(m, targs);
    if (generic === "no") return "no";
    const ps = m.params;
    if (ps.some((p) => p.arglist)) return "maybe";
    const forms = ps.length > 0 && ps[ps.length - 1].params ? [false, true] : [false];
    const fs = forms
        .map((expanded) => corresponding(args, ps, expanded))
        .filter((matched) => matched !== null)
        .map((matched) => formFit(m, matched));
    if (fs.includes("yes")) return generic;
    return fs.includes("maybe") ? "maybe" : "no";
};

const moreDerived = (found: Lookup, m: CMember): CMember[] => takeWhile(found.levels, (level) => !("lib" in level) && level.owner !== m.owner).flatMap((level) => ("lib" in level ? [] : level.members));

/**
 * An override more derived than the method may give its parameters other names and defaults, which the call uses
 * (C# spec 12.6.4.1): sure only when every one agrees.
 */
const fitOf = (found: Lookup, m: CMember, args: readonly ArgT[], targs: TypeArgs): Fit => {
    const decls = [m, ...moreDerived(found, m).filter((o) => o.override && o.kind === "method" && o.params.length === m.params.length)];
    const fs = decls.map((d) => applicable(d, args, targs));
    return fs.every((f) => f === fs[0]) ? fs[0] : "maybe";
};

/** "unknown" where one needs a type argument put in. */
const signature = (a: CMember, b: CMember): "same" | "different" | "unknown" => {
    if (a.params.length !== b.params.length || a.arity !== b.arity || a.params.some((p, i) => p.mode !== b.params[i].mode)) return "different";
    const types = a.params.map((p, i) => [paramType(a, p), paramType(b, b.params[i])] as const);
    if (types.some(([x, y]) => differ(x, y))) return "different";
    return types.every(([x, y]) => identical(x, y)) ? "same" : "unknown";
};

/** The most derived override of a method along a lookup's levels, more derived than its own; null where one's parameters can't be compared. */
const overrideOf = (found: Lookup, m: CMember): CMember | null => {
    const o = moreDerived(found, m).find((x) => x.override && x.kind === "method" && signature(x, m) !== "different");
    if (!o) return m;
    return signature(o, m) === "same" ? o : null;
};

/**
 * How a call names its method: bare or through `base.` (no extension method answers), through a value, through a
 * type, or through a name that is both a value and its type's name (`Color Color`, C# spec 12.8.7.2).
 */
export type Form = "bare" | "base" | "value" | "type" | "both";

const MEMBERS: ReadonlySet<string> = new Set(["method_declaration", "constructor_declaration", "destructor_declaration", "property_declaration", "indexer_declaration", "event_declaration", "operator_declaration", "conversion_operator_declaration", "field_declaration", "event_field_declaration"]);

const inMemberBody = (t: Flat, x: number): boolean => ["body", "accessors"].includes(t.field[x]) || t.type[x] === "accessor_list" || t.type[x] === "arrow_expression_clause";

const MAY_BE_STATIC: ReadonlySet<string> = new Set(["lambda_expression", "anonymous_method_expression", "local_function_statement"]);
const NO_INSTANCE: ReadonlySet<string> = new Set(["constructor_initializer", "parameter_list", "attribute_list"]);

const settles = (t: Flat, p: number): boolean => MEMBERS.has(t.type[p]) || NO_INSTANCE.has(t.type[p]) || (MAY_BE_STATIC.has(t.type[p]) && hasModifier(t, p, "static"));

/** Whether code at a node surely runs with an instance: in an instance member's body or accessors, in no static lambda or local function. */
const instanceContext = (t: Flat, n: number): boolean => {
    const x = closest(t, n, (y) => t.parent[y] <= 0 || settles(t, t.parent[y]));
    const p = t.parent[x];
    const ty = t.type[p];
    return p > 0 && MEMBERS.has(ty) && inMemberBody(t, x) && !hasModifier(t, p, "static") && !ty.includes("operator") && !ty.includes("field");
};

/** Whether a method stays a candidate for a call of a form: C# 7.3 drops a static one through a value, an instance one through a type or from a static context. */
const kept = (form: Form, m: CMember, t: Flat, n: number): boolean => {
    switch (form) {
        case "value":
        case "base":
            return !m.isStatic;
        case "type":
            return m.isStatic;
        case "both":
            return true;
        case "bare":
            return m.isStatic || instanceContext(t, n);
    }
};

/** Dropping the methods its form can't call before or after keeping the most derived type's gives the same line. */
export const methodOf = (cf: CFile, n: number, found: Lookup, args: readonly ArgT[], targs: TypeArgs, form: Form): CMember | null => {
    if (args.some(isDynamic)) return null;
    /** What one level settles: the method (`m`, null for none sure), "stop" when it can't be judged, null when none of its methods fits and the next level decides. */
    const atLevel = (level: Lookup["levels"][number]): { m: CMember | null } | "stop" | null => {
        if ("lib" in level || level.members.some((m) => m.kind !== "method")) return "stop";
        const cands = level.members.filter((m) => !m.override);
        const fs = cands.map((m) => fitOf(found, m, args, targs));
        if (fs.includes("maybe")) return "stop";
        const yes = cands.filter((_, i) => fs[i] === "yes");
        if (yes.length === 0) return null;
        const ok = yes.filter((m) => kept(form, m, cf.t, n));
        return { m: ok.length === 1 && (yes.length === 1 || form === "value" || form === "base" || form === "type") ? overrideOf(found, ok[0]) : null };
    };
    const settled = firstResult(found.levels, atLevel);
    if (settled !== undefined && settled !== "stop") return settled.m;
    if ((form !== "bare" && form !== "base") || !found.complete) return null;
    if (found.levels.some((level) => "lib" in level || level.members.some((m) => m.kind !== "method"))) return null;
    const live = found.levels.flatMap((level) => ("lib" in level ? [] : level.members.filter((m) => !m.override && fitOf(found, m, args, targs) !== "no")));
    return live.length === 1 ? overrideOf(found, live[0]) : null;
};

export type CtorVia = "new" | "base" | "this";

/**
 * Whether code at a node may call a constructor (C# spec 7.5.3): a private one from its type's text; a protected one
 * also from a derived class's `base(…)`, never through `new` (C# spec 7.5.4).
 */
const ctorAccess = (cf: CFile, n: number, m: CMember, via: CtorVia): boolean => PROJECT_WIDE.has(m.access) || typesAround(cf, n).includes(m.owner) || (m.access !== "private" && via === "base");

/**
 * The card a creation of a type reaches with the arguments: a declared constructor's, or its type's for an implicit or
 * a primary one. Constructors are a type's own and no extension method makes an object: the one that may apply, if
 * alone, is the one code that compiles calls.
 */
export const constructorOf = (cf: CFile, n: number, T: CType, args: readonly ArgT[], via: CtorVia): Unit | undefined => {
    if (args.some(isDynamic)) return undefined;
    const ctors = (membersOf(T).get(T.name) ?? []).filter((m) => m.kind === "ctor" && !m.isStatic);
    if (ctors.some((m) => m.conditional)) return undefined;
    // A record's copy constructor takes one argument too.
    if (T.kind === "record" && args.length === 1) return undefined;
    // No constructor written: the implicit one, which takes no argument; a struct's `new S()` is its default value whatever it declares.
    if (ctors.length === 0 || (T.value && args.length === 0 && !ctors.some((m) => m.params.length === 0))) return args.length === 0 ? T.unit : undefined;
    const live = ctors.filter((m) => ctorAccess(cf, n, m, via) && applicable(m, args, NO_TYPE_ARGS) !== "no");
    const m = live.length === 1 ? live[0] : null;
    return m?.unit ?? (m?.implicit ? T.unit : undefined);
};
