/** Node shapes of tree-sitter-python 0.25.0. */

import { namedChildren, textOf, type Flat } from "../../engine/syntax.ts";

export const PATTERNS = new Set(["pattern_list", "tuple_pattern", "list_pattern", "tuple", "list", "parenthesized_expression", "list_splat_pattern", "list_splat", "as_pattern_target", "expression_list"]);

export const identifiersIn = (t: Flat, n: number): number[] => namedChildren(t, n).filter((c) => t.type[c] === "identifier");

export const targets = (t: Flat, n: number): number[] => {
    if (n < 0) return [];
    if (t.type[n] === "identifier") return [n];
    return PATTERNS.has(t.type[n]) ? namedChildren(t, n).flatMap((c) => targets(t, c)) : [];
};

export const attributeTargets = (t: Flat, n: number): number[] => {
    if (n < 0) return [];
    if (t.type[n] === "attribute") return [n];
    return PATTERNS.has(t.type[n]) ? namedChildren(t, n).flatMap((c) => attributeTargets(t, c)) : [];
};

export const classOfMethod = (t: Flat, fn: number): number => {
    const through = (x: number, type: string) => (x >= 0 && t.type[x] === type ? t.parent[x] : x);
    const p = through(through(t.parent[fn], "decorated_definition"), "block");
    return p >= 0 && t.type[p] === "class_definition" ? p : -1;
};

export const inClassBody = (t: Flat, stmt: number): boolean => {
    const block = stmt >= 0 ? t.parent[stmt] : -1;
    return block >= 0 && t.type[block] === "block" && t.type[t.parent[block]] === "class_definition";
};

/** A definition's decorators, as written after `@` up to their arguments: `staticmethod`, `x.setter`, `typing.overload`. */
export const decorators = (t: Flat, def: number): string[] => {
    const p = t.parent[def];
    if (p < 0 || t.type[p] !== "decorated_definition") return [];
    return namedChildren(t, p)
        .filter((c) => t.type[c] === "decorator")
        .map((c) => textOf(t, c).replace(/^@\s*/, "").split("(")[0].trim());
};

export const isOverload = (t: Flat, def: number) => decorators(t, def).some((d) => /^(?:[\w.]+\.)?overload$/.test(d));

/** Whether a string is a whole annotation naming one type: `x: "Config"`, a forward reference, never `Literal["config"]`. */
export const annotationName = (t: Flat, content: number): boolean => {
    const str = t.parent[content];
    const annotation = str >= 0 ? t.parent[str] : -1;
    return (
        t.type[str] === "string" &&
        annotation >= 0 &&
        t.type[annotation] === "type" &&
        (t.field[annotation] === "type" || t.field[annotation] === "return_type") &&
        namedChildren(t, str).length === 3 &&
        /^[A-Za-z_]\w*$/.test(textOf(t, content))
    );
};
