// JLS 15.9 and 15.12: a protected constructor of another package is reached only through `super(…)` or an anonymous class.

import { named, type Named } from "../../engine/pack.ts";
import { memoize, once } from "../../../vendor/es-toolkit.ts";
import { firstResult, mapAllOrNull } from "../../core/lists.ts";
import { child } from "../../engine/syntax.ts";
import { access, importable, type Recv } from "./access.ts";
import { openOf, pkgOf, type JFile, type JType } from "./files.ts";
import { gapIn } from "./gaps.ts";
import { classTypeVar, viewType } from "./generics.ts";
import type { Lib } from "./library.ts";
import { membersOf, methodsOf, recordComponents, type JMethod, type MethodSet } from "./members.ts";
import { argCount, namesOf } from "./nodes.ts";
import { byArguments, mayApply, ofArity } from "./overloads.ts";
import { scopesUp } from "./scopes.ts";
import { keyOfParams, paramTypes } from "./signatures.ts";
import type { SType } from "./static-types.ts";
import { fqnType, superclassOf } from "./type-names.ts";

/** Read only where they tell overloads apart. */
export type Args = () => readonly SType[];

/** Each call `pick` resolved, by its name's node: its receiver binds its class's type variables. */
const receivers = memoize((_: JFile) => new Map<number, Recv>(), { cache: new WeakMap() });

/** A call's result when its method returns a type variable of its class: what the receiver binds it to. */
export const resultView = (jf: JFile, nameNode: number, m: JMethod, rt: number): JType | null => {
    const recv = receivers(jf).get(nameNode);
    if (!recv || recv.kind === "type" || m.owner.k === "lib") return null;
    return viewType(recv.kind === "self" ? recv.view : recv.type, m.owner, classTypeVar(m.owner, rt), recv.kind === "self");
};

/** `owner`: the type searched; `k`: the arguments' number. */
export const pick = (jf: JFile, n: number, owner: JType | Lib, set: MethodSet, k: number | null, recv: Recv, args: Args): JMethod | null => {
    const m = pickFrom(jf, n, owner, set, k, recv, args);
    if (m) receivers(jf).set(n, recv);
    return m;
};

const pickFrom = (jf: JFile, n: number, owner: JType | Lib, set: MethodSet, k: number | null, recv: Recv, args: Args): JMethod | null => {
    const call = jf.t.parent[n];
    if (k !== null && gapIn(jf.t, child(jf.t, call, "arguments"))) return null;
    const usable = set.list.map((m) => ({ m, a: access(jf, n, m, recv) })).filter((x) => x.a !== "no");
    const possible = ofArity(usable.map((x) => x.m), k);
    // A member whose access is open may or may not compete.
    if (usable.some((x) => x.a === "maybe" && possible.includes(x.m))) return null;
    if (possible.length > 1) return set.complete && k !== null ? byArguments(possible, args()) : null;
    if (possible.length !== 1) return null;
    const m = possible[0];
    if (k !== null && !mayApply(m, args())) return null;
    if (set.complete) return m;
    // With a supertype not read, only a call with no argument is sure, to a method nothing unseen replaces: the type's own, or a concrete one of a class it extends, no class between them open.
    if (k !== 0 || m.varargs || m.n !== 0) return null;
    const sureFrom = (s: JType | Lib | null): JMethod | null => {
        if (!s) return null;
        if (s === m.owner) return s === owner || !m.abstract ? m : null;
        if (s.k !== "lib" && openOf(s)) return null;
        return sureFrom(superclassOf(s));
    };
    return sureFrom(owner);
};

/** `m(…)`: the innermost class around with a member named m, else the static imports'. */
export const unqualified = (jf: JFile, n: number, name: string, k: number, args: Args): JMethod | null => {
    // The first class that has one, or may: past it nothing is asked.
    const inClass = firstResult(scopesUp(jf, n), (s): { method: JMethod | null } | undefined => {
        if (s.kind !== "class") return undefined;
        const T = jf.byNode.get(s.node);
        if (!T) return { method: null };
        const set = methodsOf(T, name);
        if (set.list.length > 0) return { method: pick(jf, n, T, set, k, { kind: "self", view: T }, args) };
        return set.complete ? undefined : { method: null };
    });
    if (inClass) return inClass.method;
    if (gapIn(jf.t, child(jf.t, jf.t.parent[n], "arguments"))) return null;
    // A single import's failing to name a type stops the rest: what is read depends on the order it is asked in.
    const singleSets = mapAllOrNull(
        jf.statics.filter((i) => i.local === name),
        (i) => {
            const c = fqnType(jf, namesOf(i.spec), true);
            return c.k === "type" ? methodsOf(c.t, name) : null;
        },
    );
    if (!singleSets) return null;
    const singles = singleSets.flatMap((set) => set.list.filter((m) => m.isStatic));
    // A single-static import shadows an on-demand one's method of the same parameter types.
    const starSets: MethodSet[] = jf.staticStars.map((i) => {
        const c = fqnType(jf, namesOf(i.spec), true);
        if (c.k !== "type") return { list: [], complete: false };
        const set = methodsOf(c.t, name);
        return { list: set.list.filter((m) => m.isStatic && !singles.some((x) => x.n === m.n && x.key() !== null && x.key() === m.key())), complete: set.complete };
    });
    const complete = [...singleSets, ...starSets].every((set) => set.complete);
    const candidates = [...singles, ...starSets.flatMap((set) => set.list)];
    const possible = ofArity(candidates.filter((m) => importable(jf, m)), k);
    const types = args();
    if (possible.length > 1 && complete) return byArguments(possible, types);
    if (possible.length !== 1 || !mayApply(possible[0], types)) return null;
    const m = possible[0];
    if (complete) return m;
    // An import not read may hold another; one of no parameter is shadowed by a single import's.
    return k === 0 && m.n === 0 && !m.varargs && singles.includes(m) ? m : null;
};

/** `args` null: `T::new`, which no argument tells apart. */
const oneCtor = (possible: readonly JMethod[], args: readonly SType[] | null): JMethod | null => {
    if (possible.length > 1) return args ? byArguments(possible, args) : null;
    if (possible.length !== 1) return null;
    return !args || mayApply(possible[0], args) ? possible[0] : null;
};

/** `call`: the node holding the arguments, null for `T::new`. Named by its own card, else its class's. */
export const ctorOf = (jf: JFile, n: number, T: JType, how: "new" | "anonymous" | "ref" | "this" | "super", call: { node: number; args: Args } | null): Named => {
    if ((T.kind !== "class" && T.kind !== "record") || openOf(T)) return [];
    if (call && gapIn(jf.t, child(jf.t, call.node, "arguments"))) return [];
    const reached = (c: JMethod) => (c.access === "protected" ? pkgOf(T) === jf.pkg || how === "super" || how === "anonymous" || how === "this" : access(jf, n, c, { kind: "type" }) === "yes");
    const implicit = (params: () => SType[], count: number, varargs: boolean): JMethod => ({ name: T.name, owner: T, node: -1, unit: T.unit, n: count, varargs, isStatic: false, abstract: false, access: "public", key: () => null, params });
    const implicitCtors = (): JMethod[] => {
        if (T.kind === "class") return membersOf(T).ctors.length === 0 ? [implicit(() => [], 0, false)] : [];
        // The canonical constructor is implicit unless declared: a compact one, or one taking the components' types.
        const components = recordComponents(T);
        const key = keyOfParams(T.file, components);
        const varargs = components.some((c) => T.file.t.type[c] === "spread_parameter");
        const declared = membersOf(T).ctors.some((c) => T.file.t.type[c.node] === "compact_constructor_declaration" || (c.n === components.length && key !== null && c.key() === key));
        return declared ? [] : [implicit(once(() => paramTypes(T.file, components)), components.length, varargs)];
    };
    const ctors = [...membersOf(T).ctors.filter(reached), ...implicitCtors()];
    const possible = ofArity(ctors, call ? argCount(jf.t, call.node) : null);
    const one = oneCtor(possible, call ? call.args() : null);
    const unit = one?.unit ?? (one ? T.unit : undefined);
    return named(unit, "call", T.unit);
};
