import { lookup } from "../../core/maps.ts";
import { child, childOfType, findNode, type Flat, hasToken, textOf } from "../../engine/syntax.ts";
import { perTree } from "../../core/memo.ts";
import { argumentList, holder, isVar, PRIMARY } from "./nodes.ts";

const outerTuple = (t: Flat, tuple: number): number => {
    const arg = t.parent[tuple];
    return t.type[arg] === "argument" && t.type[t.parent[arg]] === "tuple_expression" ? outerTuple(t, t.parent[arg]) : tuple;
};

/** Whether a declaration expression sits where C# allows one: after `out`, or in a tuple a deconstruction writes to. */
const declarationFits = (t: Flat, n: number): boolean => {
    const arg = t.parent[n];
    if (t.type[arg] !== "argument") return true;
    const list = t.parent[arg];
    if (t.type[list] !== "tuple_expression") return hasToken(t, arg, "out");
    const top = outerTuple(t, list);
    const p = t.parent[top];
    return (t.type[p] === "assignment_expression" || t.type[p] === "foreach_statement") && t.field[top] === "left";
};

const operator = (t: Flat, n: number): string => {
    const o = child(t, n, "operator");
    return o >= 0 ? t.type[o] : "";
};

const NAMED_BY: ReadonlySet<string> = new Set(["member_access_expression", "member_binding_expression", "qualified_name", "alias_qualified_name"]);

const endsParent = (t: Flat, n: number): boolean => {
    const p = t.parent[n];
    return t.type[p] === "conditional_access_expression" ? t.field[n] !== "condition" : NAMED_BY.has(t.type[p]) && t.field[n] === "name";
};

/** The expression a generic name ends: itself, or the member access whose last name it is (`this.a<b, c>`, `x?.a<b, c>`). */
const ending = (t: Flat, n: number): number => (t.parent[n] >= 0 && endsParent(t, n) ? ending(t, t.parent[n]) : n);

/** By an operator's node type, the field its operand sits in; null where every child is one. */
const OPERAND_FIELD = lookup<string | null>({
    binary_expression: null,
    prefix_unary_expression: null,
    postfix_unary_expression: null,
    conditional_expression: null,
    is_expression: "left",
    as_expression: "left",
    is_pattern_expression: "expression",
});

/** Whether a node is what an operator applies to: never a name ending in a generic one in C# (`F(a < b, c > -1)` is two comparisons, C# spec 6.2.5), a type after `is` or `as` aside. */
const operand = (t: Flat, n: number): boolean => {
    const field = OPERAND_FIELD(t.type[t.parent[n]]);
    return field === null || (field !== undefined && t.field[n] === field);
};

/** Type nodes that read as an expression too: `(x) - y` is a cast only where they don't (C# spec 12.9.7). */
const NAME_TYPES: ReadonlySet<string> = new Set(["identifier", "generic_name", "qualified_name", "alias_qualified_name"]);

/** Whether a cast is one C# reads: its type is no expression, or what follows `)` is `~`, `!`, `(`, a name, a literal or a keyword. */
const castFits = (t: Flat, n: number): boolean => {
    if (!NAME_TYPES.has(t.type[child(t, n, "type")])) return true;
    const value = child(t, n, "value");
    return value >= 0 && /^[\p{L}\p{Nd}_@"'(~!]/u.test(textOf(t, value));
};

/** Expressions a member access may start with beside the primary ones: a type's name. */
const QUALIFIERS: ReadonlySet<string> = new Set(["predefined_type", "qualified_name", "alias_qualified_name"]);

const GENERIC_CLOSERS: ReadonlySet<string> = new Set([">", ">=", ">>", ">>>", "<"]);

/** A C# 14 `extension(…)` block, which tree-sitter reads as a constructor of the type around it. */
const extensionBlock = (t: Flat, n: number): boolean => {
    if (textOf(t, child(t, n, "name")) !== "extension") return false;
    const owner = holder(t, holder(t, n));
    return owner >= 0 && textOf(t, child(t, owner, "name")) !== "extension";
};

type Misreading = { misread: (t: Flat, n: number) => boolean; why: string };

/** Shapes tree-sitter makes that C# can't mean (of `F(a * b)`, `F(a < b, c > d)`, `(a) - b`, `F(async);`, `x is A.B`), by node type. */
const MISREADINGS = lookup<Misreading>({
    declaration_expression: { misread: (t, n) => !declarationFits(t, n), why: "a declaration where C# allows none" },
    binary_expression: { misread: (t, n) => GENERIC_CLOSERS.has(operator(t, n)) && t.type[child(t, n, "left")] === "binary_expression" && operator(t, child(t, n, "left")) === "<", why: "a generic read as comparisons" },
    object_creation_expression: { misread: (t, n) => argumentList(t, n) < 0 && childOfType(t, n, "initializer_expression") < 0, why: "a generic read as comparisons" },
    predefined_type: { misread: (t, n) => t.type[t.parent[n]] === "argument", why: "a type read as an argument" },
    assignment_expression: { misread: (t, n) => t.type[child(t, n, "left")] === "generic_name", why: "a generic read as an assignment" },
    generic_name: { misread: (t, n) => operand(t, ending(t, n)), why: "a generic read as comparisons" },
    // `F(a < b, c > x => x)`: a return type needs parameters in parentheses (C# spec 12.19.1).
    lambda_expression: { misread: (t, n) => child(t, n, "type") >= 0 && t.type[child(t, n, "parameters")] === "implicit_parameter", why: "a comparison read as a lambda" },
    cast_expression: { misread: (t, n) => !castFits(t, n), why: "an expression read as a cast" },
    member_access_expression: { misread: (t, n) => !PRIMARY.has(t.type[child(t, n, "expression")]) && !QUALIFIERS.has(t.type[child(t, n, "expression")]), why: "an operator read into a member access" },
    variable_declarator: { misread: (t, n) => t.type[t.parent[n]] === "variable_declaration" && childOfType(t, n, "tuple_pattern") >= 0 && !isVar(t, child(t, t.parent[n], "type")), why: "a call read as a declaration" },
    constructor_declaration: { misread: extensionBlock, why: "an extension block" },
});

/** Why tree-sitter's reading of a file may not be the compiler's, or null; a doubtful file declares nothing and draws nothing. */
export const doubtOf = perTree((t: Flat): string | null => {
    if (t.errors > 0) return "a parse error";
    const misread = findNode(t, (n) => MISREADINGS(t.type[n])?.misread(t, n) === true);
    return misread < 0 ? null : (MISREADINGS(t.type[misread])?.why ?? null);
});
