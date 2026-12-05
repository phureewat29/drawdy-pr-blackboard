// JLS 15.12.2, as javac's three phases pick: a lone candidate the arguments' types rule out is no answer, as code that compiles calls another.

import { uniq } from "../../../vendor/es-toolkit.ts";
import { mapAllOrNull, reachable } from "../../core/lists.ts";
import { perObject } from "../../core/memo.ts";
import { isIface, type JType } from "./files.ts";
import { libNamed, type Lib } from "./library.ts";
import { membersOf, methodsOf, type JMethod } from "./members.ts";
import { hasModifier } from "./nodes.ts";
import { ARRAY_SUPERTYPES, BOXES, sameType, UNBOXED, UNTYPED, weaker, widens, type Fit, type SType } from "./static-types.ts";
import { closureOf, supersOf } from "./type-names.ts";

const refType = (s: SType & { k: "ref" }): JType | Lib | undefined => s.type ?? libNamed(s.key);

/** `loose` also allows boxing and unboxing; strict, identity and widening alone. */
const fits = (a: SType, p: SType, loose: boolean): Fit => {
    if (a.k === "unknown" || p.k === "unknown" || p.k === "null" || p.k === "fn") return "maybe";
    if (a.k === "fn") return fnFits(a, p);
    if (p.k === "var") return a.k === "prim" && !loose ? "no" : "maybe";
    if (a.k === "var") return p.k === "prim" && !loose ? "no" : "maybe";
    if (a.k === "null") return p.k === "prim" ? "no" : "yes";
    if (a.k === "prim") return primFits(a, p, loose);
    if (p.k === "prim") return unboxFits(a, p, loose);
    if (a.k === "array") return arrayFits(a, p);
    if (p.k === "array") return "no";
    // A parameterized parameter type (`Collection<? extends Project>`) takes a subtype of its erasure only as its arguments allow: for sure, only itself written alike.
    if (p.args && p.targs !== undefined && a.key === p.key && a.targs === p.targs) return "yes";
    const yes: Fit = p.args ? "maybe" : "yes";
    if (a.key === p.key || p.key === "java.lang.Object") return yes;
    // No other type is a final class's subtype but an enum constant's class, whose supertype is known.
    const pt = refType(p);
    const final = pt !== undefined && isFinal(pt);
    const at = refType(a);
    if (!at) return final ? "no" : "maybe";
    const c = closureOf(at);
    if (c.keys.has(p.key)) return yes;
    return c.complete || final ? "no" : "maybe";
};

type Of<K extends SType["k"]> = Extract<SType, { k: K }>;

const fnFits = (a: Of<"fn">, p: SType): Fit => {
    if (p.k === "ref") return takesFn(p, a.arity);
    return p.k === "var" ? "maybe" : "no";
};

/** Widening, or boxing then a widening reference conversion (JLS 5.3). */
const primFits = (a: Of<"prim">, p: SType, loose: boolean): Fit => {
    if (p.k === "prim") return widens(a.name, p.name) ? "yes" : "no";
    if (!loose || p.k === "array") return "no";
    return fits({ k: "ref", key: BOXES[a.name] }, p, true);
};

/** Only the eight boxes unbox (JLS 5.1.8). */
const unboxFits = (a: Of<"ref" | "array">, p: Of<"prim">, loose: boolean): Fit => {
    if (!loose || a.k === "array") return "no";
    const prim = UNBOXED[a.key];
    return prim && widens(prim, p.name) ? "yes" : "no";
};

/** An array of primitives converts to no other array type. */
const arrayFits = (a: Of<"array">, p: Of<"ref" | "array">): Fit => {
    if (p.k !== "array") return ARRAY_SUPERTYPES.has(p.key) ? "yes" : "no";
    if (a.elem.k === "prim" || p.elem.k === "prim") return sameType(a.elem, p.elem) ? "yes" : "no";
    return fits(a.elem, p.elem, false);
};

/** JDK classes their specification makes final. */
const FINAL_LIB = new Set(["java.lang.String", "java.lang.Class", "java.lang.StringBuilder", "java.lang.StringBuffer", "java.util.Optional", ...Object.values(BOXES)]);

const isFinal = (x: JType | Lib): boolean => (x.k === "lib" ? FINAL_LIB.has(x.fqn) : x.kind === "enum" || x.kind === "record" || (x.kind === "class" && hasModifier(x.file.t, x.node, "final")));

/** JLS 15.12.2.1: a lambda of `arity` parameters (null: a method reference) stands only for an interface of one abstract method taking that many. */
const takesFn = (p: SType & { k: "ref" }, arity: number | null): Fit => {
    const x = refType(p);
    if (!x) return "maybe";
    if (!isIface(x)) return "no";
    const shape = fnShape(x);
    if (!shape) return "maybe";
    if (shape.length !== 1) return "no";
    return arity === null || shape[0].some((m) => m.varargs || m.n === arity) ? "maybe" : "no";
};

/** Object's public methods, which an interface's abstract methods don't count (JLS 9.8). */
const OBJECT_PUBLIC = new Set(["equals/1", "hashCode/0", "toString/0", "getClass/0", "notify/0", "notifyAll/0", "wait/0", "wait/1", "wait/2"]);

const methodNames = (x: JType | Lib): Iterable<string> => (x.k === "lib" ? x.methods.map((m) => m.name) : membersOf(x).methods.keys());

/** By name; null where not all are known, or where a default one may override one whose parameter types can't be compared. */
const fnShape = perObject(null, (x: JType | Lib): JMethod[][] | null => {
    const unread = (y: JType | Lib | null) => y === null || (y.k === "lib" && !y.members);
    const types = reachable<JType | Lib | null>([x], (y) => (y === null || unread(y) ? [] : supersOf(y)));
    if (types.some(unread)) return null;
    // Stopping at the first name not all known: past it nothing is asked.
    const sets = mapAllOrNull(
        uniq(types.flatMap((y) => (y ? [...methodNames(y)] : []))),
        (name) => {
            const set = methodsOf(x, name);
            const live = set.list.filter((m) => !m.isStatic && !OBJECT_PUBLIC.has(`${m.name}/${m.n}`));
            const abstract = live.filter((m) => m.abstract);
            return !set.complete || live.some((m) => !m.abstract && abstract.some((a) => a.n === m.n && (a.key() === null || m.key() === null))) ? null : abstract;
        }
    );
    return sets?.filter((abstract) => abstract.length > 0) ?? null;
});

const spreadOf = (last: SType): SType => {
    if (last.k === "array") return last.elem;
    return last.k === "var" ? last : UNTYPED;
};

/** javac's phases: 1 strict, 2 loose, 3 varargs and loose. */
const applies = (m: JMethod, args: readonly SType[], phase: 1 | 2 | 3): Fit => {
    const ps = m.params();
    if (phase < 3 ? ps.length !== args.length : !m.varargs || args.length < ps.length - 1) return "no";
    const last = ps[ps.length - 1];
    return args.reduce<Fit>((all, a, i) => (all === "no" ? all : weaker(all, fits(a, phase === 3 && i >= ps.length - 1 ? spreadOf(last) : ps[i], phase > 1))), "yes");
};

export const mayApply = (m: JMethod, args: readonly SType[]): boolean => applies(m, args, 1) !== "no" || applies(m, args, 2) !== "no" || applies(m, args, 3) !== "no";

/** Provably; primitives by widening. */
const subtype = (a: SType, b: SType): boolean => {
    if (a.k === "prim" && b.k === "prim") return widens(a.name, b.name);
    // A parameterized supertype needs its arguments compared: for sure, only itself written alike.
    if (b.k === "ref" && b.args) return a.k === "ref" && a.key === b.key && b.targs !== undefined && a.targs === b.targs;
    if (a.k === "array" && b.k === "array") return a.elem.k === "prim" ? sameType(a.elem, b.elem) : subtype(a.elem, b.elem);
    if (a.k === "array" && b.k === "ref") return ARRAY_SUPERTYPES.has(b.key);
    if (a.k !== "ref" || b.k !== "ref") return false;
    if (a.key === b.key || b.key === "java.lang.Object") return true;
    const at = refType(a);
    return !!at && closureOf(at).keys.has(b.key);
};

/** JLS 15.12.2.5, provably: each of m's parameter types a subtype of o's. */
const moreSpecific = (m: JMethod, o: JMethod): boolean => {
    const a = m.params();
    const b = o.params();
    return a.length === b.length && a.every((p, i) => subtype(p, b[i]));
};

/** With one sure in the first phase: the one that may apply there, or the most specific of those sure. */
const mostSpecific = <M extends JMethod>(cands: readonly M[], first: readonly Fit[]): M | null => {
    const may = cands.filter((_, i) => first[i] !== "no");
    if (may.length === 1) return may[0];
    const best = may.filter((m) => first[cands.indexOf(m)] === "yes" && may.every((o) => o === m || (moreSpecific(m, o) && !moreSpecific(o, m))));
    return best.length === 1 ? best[0] : null;
};

/**
 * Of overloads that all fit the arguments' number: with one sure in the first phase, the most specific of those that
 * may apply there; else, as any phase may decide, a lone one that may apply in some phase.
 */
export const byArguments = <M extends JMethod>(cands: readonly M[], args: readonly SType[]): M | null => {
    const first = cands.map((m) => applies(m, args, 1));
    if (first.includes("yes")) return mostSpecific(cands, first);
    const any = cands.filter((m) => mayApply(m, args));
    return any.length === 1 ? any[0] : null;
};

/** `k` null: a method reference, any number. With no argument, a lone method of no parameter wins: javac's first phase takes it before any varargs one. */
export const ofArity = <M extends { n: number; varargs: boolean }>(list: readonly M[], k: number | null): M[] => {
    if (k === null) return [...list];
    const fixed = list.filter((m) => !m.varargs && m.n === k);
    return k === 0 && fixed.length === 1 ? fixed : list.filter((m) => (m.varargs ? k >= m.n - 1 : k === m.n));
};
