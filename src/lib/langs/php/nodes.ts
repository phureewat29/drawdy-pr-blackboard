import { ancestorOfType, child, namedChildren, textOf, type Flat } from "../../engine/syntax.ts";

export type ClassKind = "class" | "interface" | "trait" | "enum";

export const CLASS_KINDS: ReadonlyMap<string, ClassKind> = new Map([["class_declaration", "class"], ["interface_declaration", "interface"], ["trait_declaration", "trait"], ["enum_declaration", "enum"]]);

/** Code whose variables are its own. */
export const FUNCTIONS: ReadonlySet<string> = new Set(["function_definition", "method_declaration", "anonymous_function", "arrow_function"]);

export const functionAround = (t: Flat, n: number): number => ancestorOfType(t, n, FUNCTIONS);

export const nameText = (t: Flat, n: number): string => (n < 0 ? "" : textOf(t, n).replace(/\s+/g, ""));

export const modifiers = (t: Flat, n: number): ReadonlySet<string> => new Set(namedChildren(t, n).filter((c) => t.type[c].endsWith("_modifier")).map((c) => textOf(t, c).toLowerCase()));

export const classNameNode = (t: Flat, n: number): number => {
    const x = t.type[n] === "named_type" ? (namedChildren(t, n)[0] ?? -1) : n;
    return x >= 0 && (t.type[x] === "name" || t.type[x] === "qualified_name") ? x : -1;
};

export const isInstanceof = (t: Flat, n: number): boolean => t.type[child(t, n, "operator")] === "instanceof";
