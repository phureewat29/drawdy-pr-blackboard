/**
 * JLS 4.4 and 4.5.2. A type variable is what a subclass's supertype clauses bind it to. Its bound stands for it only on
 * the class's own receiver (`this`, `super`, an unqualified name): an expression's type, read without its type
 * arguments, gives no bound.
 */

import { child, namedChildren, textOf } from "../../engine/syntax.ts";
import { typeKey, type JFile, type JType } from "./files.ts";
import type { Lib } from "./library.ts";
import { supertypeNodes, typeParts } from "./nodes.ts";
import { typeParameterOf } from "./scopes.ts";
import { closureOf, resolveParts } from "./type-names.ts";

const typeParamsOf = (T: JType): string[] => {
    const t = T.file.t;
    return namedChildren(t, child(t, T.node, "type_parameters"))
        .map((tp) => namedChildren(t, tp).find((c) => t.type[c] === "type_identifier") ?? -1)
        .map((id) => (id >= 0 ? textOf(t, id) : ""));
};

/** `MM` of `class Test<MM>`; null for a method's own variable or any other type. */
export const classTypeVar = (T: JType, n: number): string | null => {
    const t = T.file.t;
    if (n < 0 || t.type[n] !== "type_identifier") return null;
    const tp = typeParameterOf(T.file, n, textOf(t, n));
    return tp >= 0 && t.parent[t.parent[tp]] === T.node ? textOf(t, n) : null;
};

type View = { k: "type"; t: JType } | { k: "var"; name: string } | null;

const sameView = (a: View, b: View): boolean => {
    if (a === null || b === null) return a === b;
    if (a.k === "type") return b.k === "type" && a.t === b.t;
    return b.k === "var" && a.name === b.name;
};

/** Through X's supertype clause `sn`, naming S, given what the variable is as S's member. */
const clauseView = (X: JType, sn: number, S: JType, up: View): View => {
    if (up?.k !== "var") return up;
    const t = X.file.t;
    const params = typeParamsOf(S);
    const generic = t.type[sn] === "generic_type" ? namedChildren(t, sn).find((c) => t.type[c] === "type_arguments") : undefined;
    const args = generic === undefined ? [] : namedChildren(t, generic);
    const arg = args.length === params.length ? (args[params.indexOf(up.name)] ?? -1) : -1;
    if (arg < 0) return null;
    const a = resolveParts(X.file, arg, typeParts(t, arg));
    if (a.k === "type") return { k: "type", t: a.t };
    return a.k === "param" && classTypeVar(X, arg) !== null ? { k: "var", name: textOf(t, arg) } : null;
};

/** The supertype clauses followed from a class up to the one declaring a variable: the guard against a hierarchy that loops, which javac rejects but the parser reads. */
const MAX_CLAUSES = 20;

/**
 * Type variable `name` of class C as a member of X, a subtype of C: the class X's supertype clauses bind it to, or a
 * type variable of X's own; null where a raw type, a wildcard, any other argument, or two paths that disagree leave it
 * unknown.
 */
const viewOf = (X: JType, C: JType, name: string, depth = 0): View => {
    if (X === C) return { k: "var", name };
    if (depth > MAX_CLAUSES) return null;
    const t = X.file.t;
    // In order, stopping at the first path that disagrees: what is read depends on the order it is asked in.
    const views = supertypeNodes(t, X.node).reduce<View[] | null>((seen, sn) => {
        if (seen === null) return null;
        const r = resolveParts(X.file, sn, typeParts(t, sn));
        if (r.k !== "type" || !closureOf(r.t).keys.has(typeKey(C))) return seen;
        const here = clauseView(X, sn, r.t, viewOf(r.t, C, name, depth + 1));
        return seen.length > 0 && !sameView(seen[0], here) ? null : [...seen, here];
    }, []);
    return views?.[0] ?? null;
};

/**
 * What S's supertype clauses bind a member's type variable to (`class Test extends Box<Real>`), or, where it is S's own
 * variable and free (in S's code, through `this` or `super`), its one bound. Elsewhere a receiver of S's type may bind
 * S's own variables to anything (`Box<Sub> b`): then nothing.
 */
export const viewType = (S: JType | Lib | null, C: JType | Lib, name: string | null, free: boolean): JType | null => {
    if (!S || !name || S.k === "lib" || C.k === "lib") return null;
    const v = viewOf(S, C, name);
    if (v?.k !== "var") return v?.k === "type" ? v.t : null;
    if (!free) return null;
    const t = S.file.t;
    const tp = namedChildren(t, child(t, S.node, "type_parameters")).find((c) => textOf(t, namedChildren(t, c).find((x) => t.type[x] === "type_identifier") ?? c) === v.name);
    return tp === undefined ? null : boundOf(S.file, tp);
};

/** Its members are the variable's (JLS 4.4); null for no bound, several, or one not read. */
export const boundOf = (jf: JFile, tp: number): JType | null => {
    const t = jf.t;
    const bound = namedChildren(t, tp).find((c) => t.type[c] === "type_bound");
    const types = bound === undefined ? [] : namedChildren(t, bound);
    if (types.length !== 1) return null;
    const r = resolveParts(jf, types[0], typeParts(t, types[0]));
    return r.k === "type" ? r.t : null;
};
