import { typeKey, type JType } from "./files.ts";
import type { Lib } from "./library.ts";

/** `ref`'s key is `typeKey`'s; `fn` is a lambda's (`arity`, its parameters' number) or a method reference's (null). */
export type SType = { k: "prim"; name: string } | { k: "null" } | { k: "ref"; key: string; type?: JType | Lib; args?: true; targs?: string } | { k: "array"; elem: SType } | { k: "var" } | { k: "fn"; arity: number | null } | { k: "unknown" };
export const UNTYPED: SType = { k: "unknown" };
export type Fit = "yes" | "no" | "maybe";

const FIT_RANK = { no: 0, maybe: 1, yes: 2 } as const satisfies Record<Fit, number>;

export const stronger = (a: Fit, b: Fit): Fit => (FIT_RANK[a] >= FIT_RANK[b] ? a : b);

export const weaker = (a: Fit, b: Fit): Fit => (FIT_RANK[a] <= FIT_RANK[b] ? a : b);

export const refTo = (T: JType): SType => ({ k: "ref", key: typeKey(T), type: T });

/** Each primitive's widening conversions (JLS 5.1.2). */
const WIDENING: Record<string, string[]> = {
    byte: ["short", "int", "long", "float", "double"],
    short: ["int", "long", "float", "double"],
    char: ["int", "long", "float", "double"],
    int: ["long", "float", "double"],
    long: ["float", "double"],
    float: ["double"],
};
export const BOXES: Record<string, string> = { int: "java.lang.Integer", long: "java.lang.Long", short: "java.lang.Short", byte: "java.lang.Byte", char: "java.lang.Character", boolean: "java.lang.Boolean", float: "java.lang.Float", double: "java.lang.Double" };
export const UNBOXED: Record<string, string> = Object.fromEntries(Object.entries(BOXES).map(([prim, box]) => [box, prim]));
const PRIMITIVES = new Set(Object.keys(BOXES));

/** The reference types an array is a subtype of (JLS 4.10.3). */
export const ARRAY_SUPERTYPES: ReadonlySet<string> = new Set(["java.lang.Object", "java.lang.Cloneable", "java.io.Serializable"]);

export const widens = (from: string, to: string): boolean => from === to || (WIDENING[from] ?? []).includes(to);

/** The JDK table's notation: `?` a type variable, `T[]` an array. */
export const libParam = (p: string): SType => {
    if (p === "?") return { k: "var" };
    if (p.endsWith("[]")) return { k: "array", elem: libParam(p.slice(0, -2)) };
    return PRIMITIVES.has(p) ? { k: "prim", name: p } : { k: "ref", key: p };
};

export const sameType = (a: SType, b: SType): boolean => {
    if (a.k === "prim" && b.k === "prim") return a.name === b.name;
    if (a.k === "ref" && b.k === "ref") return a.key === b.key;
    if (a.k === "array" && b.k === "array") return sameType(a.elem, b.elem);
    return a.k === "null" && b.k === "null";
};

/** Unary numeric promotion. */
export const promote = (prim: string): string => (prim === "byte" || prim === "short" || prim === "char" ? "int" : prim);

/** A shift takes its left operand's promoted type; other operators on numbers, binary numeric promotion. */
export const promoted = (a: string, b: string, op: string): SType => {
    if (a === "boolean" || b === "boolean") return a === b && ["&", "|", "^"].includes(op) ? { k: "prim", name: "boolean" } : UNTYPED;
    if (op === "<<" || op === ">>" || op === ">>>") return { k: "prim", name: promote(a) };
    const wide = ["double", "float", "long"].find((w) => a === w || b === w);
    return { k: "prim", name: wide ?? "int" };
};
