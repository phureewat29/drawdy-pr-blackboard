// A declaration's written types, read where they are written: as keys that tell overloads apart and find overrides (JLS 8.4.2), and as static types.

import type { RulesBinding } from "../../engine/rule-table.ts";
import { countBy } from "../../../vendor/es-toolkit.ts";
import { mapAllOrNull } from "../../core/lists.ts";
import { child, hasToken, namedChildren, subtree, textOf, type Flat } from "../../engine/syntax.ts";
import { typeKey, type JFile } from "./files.ts";
import { dimsOf, isAnnotation, isPrimitiveType, spreadType, typeParts } from "./nodes.ts";
import { typeParameterOf } from "./scopes.ts";
import { UNTYPED, type SType } from "./static-types.ts";
import { NONE, resolveParts, type TypeRes } from "./type-names.ts";

const NO_VARS: ReadonlySet<string> = new Set();

/**
 * Type arguments that constrain a type (`List<String>`, `Map<K, ? extends V>`), which its erasure alone can't compare.
 * An unbounded wildcard constrains nothing (`Class<?>`), nor does one of `lone`, a method's type variable that inference
 * binds from this argument alone (`<T> T fromJson(String json, Class<T> c)` takes any `Class`).
 */
const constrained = (t: Flat, n: number, lone: ReadonlySet<string> = NO_VARS): boolean =>
    subtree(t, n).some((x) => t.type[x] === "type_arguments" && namedChildren(t, x).some((c) => (t.type[c] === "wildcard" ? namedChildren(t, c).some((b) => !isAnnotation(t, b)) : t.type[c] !== "type_identifier" || !lone.has(textOf(t, c)))));

/**
 * Type variables written with no bound that appear once among the parameters' types: inference binds such a variable
 * from that argument alone, whatever its type arguments are (JLS 18.5.1).
 */
export const loneVars = (t: Flat, decl: number, params: readonly number[]): ReadonlySet<string> => {
    const tps = child(t, decl, "type_parameters");
    if (tps < 0) return NO_VARS;
    const free = new Set(
        namedChildren(t, tps).flatMap((tp) => {
            const parts = namedChildren(t, tp).filter((c) => !isAnnotation(t, c));
            return t.type[tp] === "type_parameter" && parts.length === 1 && t.type[parts[0]] === "type_identifier" ? [textOf(t, parts[0])] : [];
        })
    );
    if (free.size === 0) return NO_VARS;
    const uses = params.flatMap((p) => subtree(t, p).filter((x) => t.type[x] === "type_identifier" && free.has(textOf(t, x)))).map((x) => textOf(t, x));
    const counts = countBy(uses, (name) => name);
    return new Set([...free].filter((v) => counts[v] === 1));
};

const keyOfRes = (r: TypeRes): string | null => {
    switch (r.k) {
        case "type":
            return typeKey(r.t);
        case "lib":
            return r.lib.fqn;
        case "none":
            return r.fqn ?? null;
        case "param":
        case "unknown":
            return null;
        default: {
            const unread: never = r;
            return unread;
        }
    }
};

/** Null when a parameter's type can't be told apart from others. */
export const keyOfParams = (jf: JFile, params: readonly number[]): string | null => {
    const t = jf.t;
    const keyOf = (p: number): string | null => {
        const spread = t.type[p] === "spread_parameter";
        return keyOfType(jf, spread ? spreadType(t, p) : child(t, p, "type"), (spread ? 1 : 0) + dimsOf(t, child(t, p, "dimensions")));
    };
    // Stopping at the first that can't be told: what is read depends on the order it is asked in.
    return mapAllOrNull(params, keyOf)?.join(",") ?? null;
};

/** The type variables' first bounds followed for an erasure (`<T extends U, U extends V>`): the guard against bounds that loop, which javac rejects but the parser reads. */
const MAX_BOUNDS = 8;

/** A type variable's key is its erasure's (its first bound's, else Object's): methods whose parameters' keys match override one another, or clash. */
const keyOfType = (jf: JFile, n: number, dims: number, depth = 0): string | null => {
    const t = jf.t;
    if (n < 0 || depth > MAX_BOUNDS) return null;
    if (isPrimitiveType(t, n)) return textOf(t, n) + "[]".repeat(dims);
    if (t.type[n] === "array_type") return keyOfType(jf, child(t, n, "element"), dims + dimsOf(t, child(t, n, "dimensions")), depth);
    const parts = typeParts(t, n);
    const r = parts.length > 0 ? resolveParts(jf, n, parts) : NONE;
    if (r.k === "param") return keyOfVariable(jf, n, parts[0], dims, depth);
    const name = keyOfRes(r);
    return name === null ? null : name + "[]".repeat(dims);
};

const keyOfVariable = (jf: JFile, n: number, name: string, dims: number, depth: number): string | null => {
    const t = jf.t;
    const tp = typeParameterOf(jf, n, name);
    if (tp < 0) return null;
    const bound = namedChildren(t, tp).find((c) => t.type[c] === "type_bound");
    return bound === undefined ? `java.lang.Object${"[]".repeat(dims)}` : keyOfType(jf, namedChildren(t, bound)[0] ?? -1, dims, depth + 1);
};

/** Written after its name, `int x[]`; a varargs parameter's one. */
export const bindingDims = (t: Flat, b: RulesBinding): number => {
    const p = t.parent[b.node];
    return t.type[p] === "variable_declarator" && t.type[t.parent[p]] === "spread_parameter" ? 1 : dimsOf(t, child(t, p, "dimensions"));
};

/** `java.util.Map<java.lang.reflect.TypeVariable<?>,java.lang.reflect.Type>`; undefined where a name isn't known or is a type variable. */
const writtenKey = (jf: JFile, n: number): string | undefined => {
    const t = jf.t;
    const ty = t.type[n];
    if (isPrimitiveType(t, n)) return textOf(t, n);
    if (ty === "annotated_type") {
        const inner = namedChildren(t, n).find((c) => !isAnnotation(t, c));
        return inner === undefined ? undefined : writtenKey(jf, inner);
    }
    if (ty === "array_type") {
        const elem = writtenKey(jf, child(t, n, "element"));
        return elem === undefined ? undefined : elem + "[]".repeat(dimsOf(t, child(t, n, "dimensions")));
    }
    // `Outer<A>.Inner` names its outer type's arguments where its key doesn't.
    if (ty !== "generic_type" && subtree(t, n).some((x) => t.type[x] === "type_arguments")) return undefined;
    const parts = typeParts(t, n);
    if (parts.length === 0) return undefined;
    const base = keyOfRes(resolveParts(jf, n, parts)) ?? undefined;
    if (base === undefined || ty !== "generic_type") return base;
    const targs = argsKey(jf, n);
    return targs === undefined ? undefined : base + targs;
};

/** A type argument by `writtenKey`: `?`, `? extends java.lang.Number`. */
const argKey = (jf: JFile, c: number): string | undefined => {
    const t = jf.t;
    if (t.type[c] !== "wildcard") return writtenKey(jf, c);
    const bound = namedChildren(t, c).filter((b) => !isAnnotation(t, b));
    if (bound.length === 0) return "?";
    const k = writtenKey(jf, bound[bound.length - 1]);
    return k === undefined ? undefined : `? ${hasToken(t, c, "super") ? "super" : "extends"} ${k}`;
};

const argsKey = (jf: JFile, n: number): string | undefined => {
    const t = jf.t;
    const lists = namedChildren(t, n).filter((c) => t.type[c] === "type_arguments");
    if (lists.length !== 1 || namedChildren(t, n).some((c) => t.type[c] === "scoped_type_identifier")) return undefined;
    // In order, stopping at the first not known, as `keyOfParams` does.
    const keys = namedChildren(t, lists[0]).reduce<string[] | undefined>((done, c) => {
        if (!done) return undefined;
        const k = argKey(jf, c);
        return k === undefined ? undefined : [...done, k];
    }, []);
    return keys === undefined ? undefined : `<${keys.join(",")}>`;
};

const arrayOf = (elem: SType, dims: number): SType => (dims > 0 ? arrayOf({ k: "array", elem }, dims - 1) : elem);

/** `args`: what its type arguments constrain. */
const resType = (r: TypeRes, args: { args?: true; targs?: string }): SType => {
    switch (r.k) {
        case "type":
            return { k: "ref", key: typeKey(r.t), type: r.t, ...args };
        case "lib":
            return { k: "ref", key: r.lib.fqn, type: r.lib, ...args };
        case "param":
            return { k: "var" };
        case "none":
            return r.fqn ? { k: "ref", key: r.fqn, ...args } : UNTYPED;
        case "unknown":
            return UNTYPED;
    }
};

/** `dims`: more array dimensions; `lone`: its method's type variables `constrained` lets go. */
export const staticType = (jf: JFile, n: number, dims = 0, lone: ReadonlySet<string> = NO_VARS): SType => {
    const t = jf.t;
    if (n < 0) return UNTYPED;
    if (isPrimitiveType(t, n)) return arrayOf({ k: "prim", name: textOf(t, n) }, dims);
    if (t.type[n] === "array_type") return staticType(jf, child(t, n, "element"), dims + dimsOf(t, child(t, n, "dimensions")));
    const parts = typeParts(t, n);
    if (parts.length === 0) return UNTYPED;
    const r = resolveParts(jf, n, parts);
    const constrains = constrained(t, n, lone);
    const targs = constrains && t.type[n] === "generic_type" ? argsKey(jf, n) : undefined;
    const args = constrains ? { args: true as const, ...(targs !== undefined ? { targs } : {}) } : {};
    return arrayOf(resType(r, args), dims);
};

/** A varargs one as its array. */
export const paramTypes = (jf: JFile, params: readonly number[], lone: ReadonlySet<string> = NO_VARS): SType[] => {
    const t = jf.t;
    return params.map((p) => (t.type[p] === "spread_parameter" ? staticType(jf, spreadType(t, p), 1, lone) : staticType(jf, child(t, p, "type"), dimsOf(t, child(t, p, "dimensions")), lone)));
};
