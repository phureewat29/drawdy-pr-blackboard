/** C#'s numeric typing: literals' types and values (C# spec 6.4.5), numeric promotion (12.4.7), and operators on primitives. */

import { attempt } from "../../../vendor/es-toolkit.ts";
import { lookup } from "../../core/maps.ts";
import { BOOL, KEYWORD_TYPES, STRING, UNTYPED, type Prim, type SType } from "./static-types.ts";

/** A primitive that is surely no constant: a variable's, a call's. */
export const variable = (s: SType): SType => (s.k === "prim" ? { k: "prim", name: s.name, variable: true } : s);

const INT_MAX = 2n ** 31n - 1n;
const UINT_MAX = 2n ** 32n - 1n;
const LONG_MAX = 2n ** 63n - 1n;

/** The types an integer literal may have by its suffix, in order: the first whose range holds its value, else ulong. */
const INTEGER_TYPES: Record<string, [name: string, max: bigint][]> = { "": [["int", INT_MAX], ["uint", UINT_MAX], ["long", LONG_MAX]], u: [["uint", UINT_MAX]], l: [["long", LONG_MAX]], ul: [], lu: [] };

/** An integer literal's type and value (C# spec 6.4.5.3). */
export const integerType = (text: string): SType => {
    const s = text.replace(/_/g, "").toLowerCase();
    const suffix = /(ul|lu|u|l)$/.exec(s)?.[1] ?? "";
    const digits = s.slice(0, s.length - suffix.length);
    const [, v] = attempt(() => BigInt(/^0[xb]/.test(digits) ? digits : digits.replace(/^0+(?=\d)/, "")));
    if (v === null) return UNTYPED;
    const name = INTEGER_TYPES[suffix].find(([, max]) => v <= max)?.[0] ?? "ulong";
    return v <= BigInt(Number.MAX_SAFE_INTEGER) ? { k: "prim", name, value: Number(v) } : { k: "prim", name };
};

const REAL_SUFFIXES = lookup<string>({ f: "float", m: "decimal" });

/** A real literal's type, and its value where every real type keeps it: zero, or too large to round to zero (a float's least is 1.4e-45, a decimal's 1e-28). */
export const realType = (text: string): SType => {
    const s = text.toLowerCase().replace(/_/g, "");
    const value = Number(s.replace(/[fdm]$/, ""));
    return { k: "prim", name: REAL_SUFFIXES(s.slice(-1)) ?? "double", ...(value === 0 || (Number.isFinite(value) && Math.abs(value) >= 1e-27) ? { value } : {}) };
};

const isReal = (name: string): boolean => KEYWORD_TYPES.get(name)?.kind === "real";

/** The types binary numeric promotion takes when either operand has one, widest first. */
const WIDEST = ["decimal", "double", "float", "ulong", "long"];

/** Binary numeric promotion (C# spec 12.4.7.3) of two primitives other than bool, nint and nuint. */
const promoted = (a: string, b: string): string => {
    const wide = WIDEST.find((n) => a === n || b === n);
    if (wide) return wide;
    if (a !== "uint" && b !== "uint") return "int";
    return ["sbyte", "short", "int"].includes(a === "uint" ? b : a) ? "long" : "uint";
};

const SMALL: ReadonlySet<string> = new Set(["sbyte", "byte", "short", "ushort", "char"]);

/** A primitive's type after `+`, `-` or `~` and as a shift's left operand (C# spec 12.4.7.2). */
const unaryPromoted = (a: string): string => (SMALL.has(a) ? "int" : a);

const COMPARISONS: ReadonlySet<string> = new Set(["==", "!=", "<", ">", "<=", ">="]);
const LOGICAL: ReadonlySet<string> = new Set(["&", "|", "^", "&&", "||"]);
const BITWISE: ReadonlySet<string> = new Set(["&", "|", "^"]);
const SHIFTS: ReadonlySet<string> = new Set(["<<", ">>", ">>>"]);
const ARITHMETIC: ReadonlySet<string> = new Set(["+", "-", "*", "/", "%", ...BITWISE]);

const isString = (x: SType): boolean => x.k === "keyword" && x.name === "string";

/** Whether `+` surely concatenates: a string and a string, a primitive or null, where no user-defined `+` can take part. */
const concatenates = (a: SType, b: SType): boolean => {
    const plain = (x: SType) => x.k === "prim" || x.k === "null" || isString(x);
    return plain(a) && plain(b) && (isString(a) || isString(b));
};

/** A binary operator's result on primitives (C# spec 12.12): only where no user-defined operator can take part; a variable where an operand is one. */
export const binaryType = (op: string, a: SType, b: SType): SType => {
    if (a.k !== "prim" || b.k !== "prim") return op === "+" && concatenates(a, b) ? STRING : UNTYPED;
    const flag = (s: Prim): SType => (a.variable || b.variable ? { ...s, variable: true } : s);
    if (COMPARISONS.has(op)) return BOOL;
    if (a.name === "bool" || b.name === "bool") return a.name === b.name && LOGICAL.has(op) ? BOOL : UNTYPED;
    if ([a.name, b.name].some((x) => x === "nint" || x === "nuint")) return UNTYPED;
    if (SHIFTS.has(op)) return isReal(a.name) ? UNTYPED : flag({ k: "prim", name: unaryPromoted(a.name) });
    if (BITWISE.has(op) && (isReal(a.name) || isReal(b.name))) return UNTYPED;
    return ARITHMETIC.has(op) ? flag({ k: "prim", name: promoted(a.name, b.name) }) : UNTYPED;
};

const SIGNS = new Map<string, (v: number) => number>([["+", (v) => v], ["-", (v) => -v], ["~", (v) => ~v]]);

/** `-2147483648` and `-9223372036854775808`: int's and long's least values, whose digits alone are no int or long (C# spec 6.4.5.3). */
const leastValue = (literal: string): SType | undefined => {
    if (/[ul]$|^0[xb]/i.test(literal)) return undefined;
    const v = BigInt(literal.replace(/_/g, "").replace(/^0+(?=\d)/, "") || "0");
    if (v === INT_MAX + 1n) return { k: "prim", name: "int", value: -2147483648 };
    return v === LONG_MAX + 1n ? { k: "prim", name: "long" } : undefined;
};

/** A prefix operator's result on a primitive; `+`, `-` and `~` carry a literal's value for constant conversions. `literal`: the operand's text, where it is an integer literal. */
export const prefixType = (op: string, a: SType, literal: string | null): SType => {
    if (a.k !== "prim") return UNTYPED;
    if (op === "!") return a.name === "bool" ? BOOL : UNTYPED;
    if (op === "++" || op === "--") return variable(a);
    const sign = SIGNS.get(op);
    if (!sign || a.name === "bool" || a.name === "nint" || a.name === "nuint" || (op === "~" && isReal(a.name))) return UNTYPED;
    const least = op === "-" && literal !== null ? leastValue(literal) : undefined;
    if (least) return least;
    if (op === "-" && a.name === "ulong") return UNTYPED;
    const name = op === "-" && a.name === "uint" ? "long" : unaryPromoted(a.name);
    const value = a.value === undefined || (op === "~" && name !== "int") ? undefined : sign(a.value);
    return { k: "prim", name, ...(value !== undefined ? { value } : {}), ...(a.variable ? { variable: true as const } : {}) };
};
