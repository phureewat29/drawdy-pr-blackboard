/**
 * Static types as overload resolution reads and compares them: what a type node is where it is written, identity, and
 * implicit conversions (C# spec 10.2). Two types written alike in one non-generic class's code are one type, whatever
 * they name.
 */

import type { RulesScope } from "../../engine/rule-table.ts";
import { lookup } from "../../core/maps.ts";
import { child, namedChildren, textOf } from "../../engine/syntax.ts";
import { bodyOf, inBody, openOf, scopesAround, type CFile, type CType } from "./files.ts";
import { typeArgs } from "./nodes.ts";
import { CHAIN_CAP, derives, knownChain, supersOf, typeAt } from "./type-names.ts";

/**
 * A primitive's `value` is a literal's, and `variable` marks one surely no constant: constant conversions need both. A
 * `keyword` type is a reference type a keyword names. Nothing that names a type parameter is known: one class's code
 * serves every instantiation.
 */
export type SType =
    | { k: "prim"; name: string; value?: number; variable?: true }
    | { k: "null" }
    | { k: "default" }
    | { k: "type"; t: CType; args?: SType[] }
    | { k: "keyword"; name: "string" | "object" | "dynamic" }
    | { k: "written"; key: string }
    | { k: "array"; elem: SType; rank: number }
    | { k: "nullable"; of: SType }
    | { k: "fn" }
    | { k: "unknown" };

export const UNTYPED: SType = { k: "unknown" };
export const STRING: SType = { k: "keyword", name: "string" };
/** `dynamic`: a call with an argument of it is bound when it runs. */
const DYNAMIC: SType = { k: "keyword", name: "dynamic" };
export const BOOL: SType = { k: "prim", name: "bool", variable: true };

type Keyword = { net: string; kind: "bool" | "integral" | "real" | "string" | "object" };

/** C#'s keyword types (C# spec 8.2.3, 8.2.5, 8.3.5): the .NET type each names, and its kind. */
export const KEYWORD_TYPES: ReadonlyMap<string, Keyword> = new Map<string, Keyword>([
    ["bool", { net: "Boolean", kind: "bool" }],
    ["char", { net: "Char", kind: "integral" }],
    ["sbyte", { net: "SByte", kind: "integral" }],
    ["byte", { net: "Byte", kind: "integral" }],
    ["short", { net: "Int16", kind: "integral" }],
    ["ushort", { net: "UInt16", kind: "integral" }],
    ["int", { net: "Int32", kind: "integral" }],
    ["uint", { net: "UInt32", kind: "integral" }],
    ["long", { net: "Int64", kind: "integral" }],
    ["ulong", { net: "UInt64", kind: "integral" }],
    ["nint", { net: "IntPtr", kind: "integral" }],
    ["nuint", { net: "UIntPtr", kind: "integral" }],
    ["float", { net: "Single", kind: "real" }],
    ["double", { net: "Double", kind: "real" }],
    ["decimal", { net: "Decimal", kind: "real" }],
    ["string", { net: "String", kind: "string" }],
    ["object", { net: "Object", kind: "object" }],
]);

/** `T?`: a nullable value type; of a reference type, that type; of a type not known, its own written type. */
const nullableType = (cf: CFile, n: number): SType => {
    const of = staticType(cf, child(cf.t, n, "type"));
    if (of.k === "prim" || (of.k === "type" && (of.t.value || of.t.kind === "enum"))) return { k: "nullable", of };
    if (of.k === "type" || of.k === "keyword") return of;
    return of.k === "written" ? written(cf, n) : UNTYPED;
};

const namedType = (cf: CFile, n: number): SType => {
    const r = typeAt(cf, n);
    if (r.k === "type") return cf.t.type[n] === "generic_name" ? { k: "type", t: r.t, args: typeArgs(cf.t, n).map((a) => staticType(cf, a)) } : { k: "type", t: r.t };
    return r.k === "unknown" ? written(cf, n) : UNTYPED;
};

type TypeRule = (cf: CFile, n: number) => SType;

const untyped: TypeRule = () => UNTYPED;

const STATIC_TYPE = lookup<TypeRule>({
    predefined_type: (cf, n) => {
        const k = textOf(cf.t, n);
        const kind = KEYWORD_TYPES.get(k)?.kind;
        if (kind === undefined) return UNTYPED;
        return kind === "string" || kind === "object" ? { k: "keyword", name: kind } : { k: "prim", name: k };
    },
    nullable_type: nullableType,
    array_type: (cf, n) => {
        const rank = child(cf.t, n, "rank");
        const elem = staticType(cf, child(cf.t, n, "type"));
        return elem.k === "unknown" ? UNTYPED : { k: "array", elem, rank: 1 + (rank >= 0 ? (textOf(cf.t, rank).match(/,/g) ?? []).length : 0) };
    },
    // `dynamic` is a contextual keyword: tree-sitter reads it as a name.
    identifier: (cf, n) => (textOf(cf.t, n) === "dynamic" ? DYNAMIC : namedType(cf, n)),
    generic_name: namedType,
    qualified_name: namedType,
});

export const staticType = (cf: CFile, n: number): SType => (n < 0 ? UNTYPED : (STATIC_TYPE(cf.t.type[n]) ?? untyped)(cf, n));

const varies = (s: RulesScope, text: string): boolean => {
    const params = [...s.names].filter(([, bs]) => bs.some((b) => b.kind === "type")).map(([name]) => name);
    return s.kind === "class" ? params.length > 0 : params.some((v) => new RegExp(`\\b${v}\\b`).test(text));
};

/**
 * A type written but not known, keyed by its text and the class whose code it is in (its body apart from its header):
 * there, the same text names the same type. Not inside a generic class, nor naming a method's type parameter, where it
 * may name another type for each instantiation.
 */
const written = (cf: CFile, n: number): SType => {
    const text = textOf(cf.t, n).replace(/\s+/g, "");
    const scopes = scopesAround(cf, n);
    const cls = scopes.find((s) => s.kind === "class");
    if (!cls || scopes.some((s) => varies(s, text))) return UNTYPED;
    const T = cf.byNode.get(cls.node);
    return { k: "written", key: `${cf.path}#${cls.node}${T && inBody(T, n) ? "" : "h"}|${text}` };
};

/** Whether a type's name means one type wherever it's used: no type around it takes type arguments. */
const closed = (T: CType): boolean => !T.outer || (T.outer.arity === 0 && closed(T.outer));

const exact = (a: SType): boolean => {
    switch (a.k) {
        case "prim":
        case "keyword":
            return true;
        case "type":
            return closed(a.t) && (a.args ?? []).length === a.t.arity && (a.args ?? []).every(exact);
        case "array":
            return exact(a.elem);
        case "nullable":
            return exact(a.of);
        case "null":
        case "default":
        case "written":
        case "fn":
        case "unknown":
            return false;
        default: {
            const never: never = a;
            return never;
        }
    }
};

const sameType = (a: SType, b: SType): boolean => {
    switch (a.k) {
        case "prim":
            return b.k === "prim" && a.name === b.name;
        case "keyword":
            return b.k === "keyword" && a.name === b.name;
        case "written":
            return b.k === "written" && a.key === b.key;
        case "type": {
            if (b.k !== "type") return false;
            const xa = a.args ?? [];
            const ya = b.args ?? [];
            return a.t === b.t && xa.length === ya.length && xa.every((x, i) => sameType(x, ya[i]));
        }
        case "array":
            return b.k === "array" && a.rank === b.rank && sameType(a.elem, b.elem);
        case "nullable":
            return b.k === "nullable" && sameType(a.of, b.of);
        case "null":
        case "default":
        case "fn":
        case "unknown":
            return false;
    }
};

/** Whether two static types are surely one type: an identity conversion (C# spec 10.2.2). */
export const identical = (a: SType, b: SType): boolean => sameType(a, b) && (exact(a) || a.k === "written");

/** Whether two static types are surely different types: both known exactly (object and dynamic are one). */
export const differ = (a: SType, b: SType): boolean => exact(a) && exact(b) && !sameType(a, b) && !(a.k === "keyword" && b.k === "keyword" && a.name !== "string" && b.name !== "string");

export type Fit = "yes" | "no" | "maybe";

/** Each primitive's implicit numeric conversions (C# spec 10.2.3). */
const WIDENING = lookup<string[]>({
    sbyte: ["short", "int", "long", "float", "double", "decimal", "nint"],
    byte: ["short", "ushort", "int", "uint", "long", "ulong", "float", "double", "decimal", "nint", "nuint"],
    short: ["int", "long", "float", "double", "decimal", "nint"],
    ushort: ["int", "uint", "long", "ulong", "float", "double", "decimal", "nint", "nuint"],
    int: ["long", "float", "double", "decimal", "nint"],
    uint: ["long", "ulong", "float", "double", "decimal", "nuint"],
    long: ["float", "double", "decimal"],
    ulong: ["float", "double", "decimal"],
    char: ["ushort", "int", "uint", "long", "ulong", "float", "double", "decimal", "nint", "nuint"],
    float: ["double"],
    nint: ["long", "float", "double", "decimal"],
    nuint: ["ulong", "float", "double", "decimal"],
});

const widens = (from: string, to: string): boolean => from === to || (WIDENING(from) ?? []).includes(to);

/** The range an int or long constant converts into (C# spec 10.2.11). */
const RANGES = lookup<[number, number]>({ sbyte: [-128, 127], byte: [0, 255], short: [-32768, 32767], ushort: [0, 65535], uint: [0, 4294967295], ulong: [0, Number.MAX_SAFE_INTEGER] });

export type Prim = SType & { k: "prim" };

const primFits = (a: Prim, p: string): Fit => {
    if (widens(a.name, p)) return "yes";
    if (a.name === "nint" || a.name === "nuint" || p === "nint" || p === "nuint") return "maybe";
    const range = RANGES(p);
    if (!range || !(a.name === "int" || (a.name === "long" && p === "ulong"))) return "no";
    if (a.value !== undefined) return a.value >= range[0] && a.value <= range[1] ? "yes" : "no";
    return a.variable ? "no" : "maybe";
};

/**
 * Only a constant zero converts to an enum (C# spec 10.2.4), of an integer type; in Roslyn of a real one too (`0.0`,
 * `0m`, `1e-50f`), of a char never. Sure only for an integer.
 */
const enumZero = (a: Prim): Fit => {
    if (a.name === "bool" || a.variable) return "no";
    if (a.value === undefined || a.name === "char") return "maybe";
    if (a.value !== 0) return "no";
    return KEYWORD_TYPES.get(a.name)?.kind === "integral" ? "yes" : "maybe";
};

/** Whether a type or a type above it declares a user-defined conversion; true where that isn't known. */
const convertsImplicitly = (T: CType, depth = 0): boolean => {
    if (depth > CHAIN_CAP || openOf(T)) return true;
    const t = T.file.t;
    if (namedChildren(t, bodyOf(T)).some((c) => t.type[c] === "conversion_operator_declaration" || t.type[c].startsWith("preproc"))) return true;
    const b = supersOf(T).base;
    return b === null || (b !== undefined && !("lib" in b) && convertsImplicitly(b, depth + 1));
};

/** Whether a type is a class's, an interface's or a delegate's: one null converts to. */
const isReference = (T: CType): boolean => !T.value && T.kind !== "enum";

/** A non-generic type whose name means one type everywhere: what "derives" and "declares no conversion" can be judged on. */
const plain = (a: SType): a is SType & { k: "type" } => a.k === "type" && a.t.arity === 0 && !a.args?.length && closed(a.t);

const userFrom = (x: SType): boolean => x.k === "type" && convertsImplicitly(x.t);

const noWhen = (sure: boolean): Fit => (sure ? "no" : "maybe");

const intoNullablePrim = (a: SType, p: string): Fit => {
    if (a.k === "prim") return widens(a.name, p) ? "yes" : noWhen(primFits(a, p) === "no");
    if (a.k === "nullable") return a.of.k === "prim" && widens(a.of.name, p) ? "yes" : "maybe";
    if (a.k === "keyword" || a.k === "array" || a.k === "fn") return "no";
    return a.k === "type" ? noWhen(!userFrom(a)) : "maybe";
};

const intoNullable = (a: SType, of: SType): Fit => {
    if (a.k === "null") return "yes";
    if (of.k === "prim") return intoNullablePrim(a, of.name);
    if (of.k === "type" && a.k === "type" && a.t === of.t && plain(a)) return "yes";
    return of.k === "type" && of.t.kind === "enum" && a.k === "prim" ? noWhen(enumZero(a) === "no") : "maybe";
};

const intoType = (a: SType, p: SType & { k: "type" }): Fit => {
    const D = p.t;
    const userTo = convertsImplicitly(D);
    if (a.k === "null") return isReference(D) ? "yes" : noWhen(D.kind === "enum" || !userTo);
    if (a.k === "prim") return D.kind === "enum" ? enumZero(a) : noWhen(D.kind === "interface" || D.kind === "delegate" || !userTo);
    if (a.k === "keyword") return noWhen(a.name === "object" || D.kind === "enum" || D.kind === "interface" || D.kind === "delegate" || !userTo);
    if (a.k !== "type" || !plain(p)) return "maybe";
    if (derives(a.t, D)) return "yes";
    return noWhen(plain(a) && knownChain(a.t) && !convertsImplicitly(a.t) && !userTo);
};

/**
 * Whether an argument of static type `a` converts to a parameter of type `p` (C# spec 10.2). "yes" only through a
 * conversion that surely exists, "no" only where none can, a user-defined one included (between primitives, strings
 * and types whose every supertype is read and declares no conversion operator), else "maybe".
 */
export const fits = (a: SType, p: SType): Fit => {
    if (identical(a, p) || a.k === "default") return "yes";
    // A ref struct never boxes (to object or an interface it implements, no conversion); to another type only a user-defined one converts it.
    if (a.k === "type" && a.t.refStruct) return "maybe";
    if (a.k === "unknown" || p.k === "unknown" || a.k === "written" || p.k === "written" || (a.k === "keyword" && a.name === "dynamic")) return "maybe";
    // To object or dynamic: anything but a lambda (it may have no natural type).
    if (p.k === "keyword" && p.name !== "string") return a.k === "fn" ? "maybe" : "yes";
    switch (p.k) {
        case "keyword":
            if (a.k === "null") return "yes";
            if (a.k === "type") return noWhen(!userFrom(a));
            return a.k === "nullable" ? noWhen(a.of.k === "prim") : "no";
        case "prim":
            if (a.k === "prim") return primFits(a, p.name);
            if (a.k === "type") return noWhen(a.t.kind === "enum" || !userFrom(a));
            return a.k === "nullable" ? noWhen(a.of.k === "prim" || (a.of.k === "type" && !userFrom(a.of))) : "no";
        case "nullable":
            return intoNullable(a, p.of);
        case "array":
            if (a.k === "null") return "yes";
            if (a.k === "prim" || a.k === "keyword" || a.k === "fn") return "no";
            return a.k === "type" ? noWhen(!userFrom(a)) : "maybe";
        case "type":
            return intoType(a, p);
        case "null":
        case "default":
        case "fn":
            return "maybe";
        default: {
            const never: never = p;
            return never;
        }
    }
};
