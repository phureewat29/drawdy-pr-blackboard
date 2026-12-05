/** tree-sitter-c-sharp 0.23.5's node shapes, as the rule table and the resolver read them. */

import { afterSubtree, child, childOfType, children, type Flat, hasToken, namedChildren, nodesWhere, subtree, textOf } from "../../engine/syntax.ts";
import { perTree } from "../../core/memo.ts";
import { lineAt } from "../../core/text.ts";

/** An identifier as C# compares it (C# spec 6.4.3): `@` dropped, `\u` escapes read, formatting characters removed. */
export const bare = (name: string): string => {
    const s = name.startsWith("@") ? name.slice(1) : name;
    return /[\\\p{Cf}]/u.test(s) ? s.replace(/\\u([0-9a-fA-F]{4})|\\U([0-9a-fA-F]{8})/g, (_, a: string, b: string) => String.fromCodePoint(parseInt(a ?? b, 16))).replace(/\p{Cf}/gu, "") : s;
};

/** A node's child in a field, else its first child of a type: tree-sitter-c-sharp gives some forms no field. */
export const fieldOr = (t: Flat, n: number, field: string, type: string): number => {
    const c = child(t, n, field);
    return c >= 0 ? c : childOfType(t, n, type);
};

/** The generic name an identifier heads (`Foo` of `Foo<int>`), else the identifier. */
export const genericOf = (t: Flat, n: number): number => (t.type[t.parent[n]] === "generic_name" ? t.parent[n] : n);

const TYPE_KINDS = { class_declaration: "class", struct_declaration: "struct", record_declaration: "record", interface_declaration: "interface", enum_declaration: "enum" } as const;
export type TypeKind = (typeof TYPE_KINDS)[keyof typeof TYPE_KINDS];
const KIND_OF: ReadonlyMap<string, TypeKind> = new Map(Object.entries(TYPE_KINDS));
export const TYPE_DECLARATIONS: ReadonlySet<string> = new Set(KIND_OF.keys());

export const typeKindOf = (type: string): TypeKind | undefined => KIND_OF.get(type);

export const TYPE_OR_DELEGATE: ReadonlySet<string> = new Set([...TYPE_DECLARATIONS, "delegate_declaration"]);

/** `#if`, `#elif` and `#else`: what they hold is compiled in some builds only. */
const CONDITIONAL: ReadonlySet<string> = new Set(["preproc_if", "preproc_elif", "preproc_else", "preproc_if_in_attribute_list"]);

const pastConditionals = (t: Flat, n: number): number => (n >= 0 && CONDITIONAL.has(t.type[n]) ? pastConditionals(t, t.parent[n]) : n);

/** The node a node sits in, past any `#if` around it. */
export const holder = (t: Flat, n: number): number => pastConditionals(t, t.parent[n]);

/** 1 for every node under `#if`, `#elif` or `#else`, the directive itself aside: a table, as every identifier asks. */
const conditionals = perTree((t: Flat): Uint8Array => nodesWhere(t, (n) => CONDITIONAL.has(t.type[n])).reduce((inside, c) => inside.fill(1, c + 1, afterSubtree(t, c)), new Uint8Array(t.count)));

export const conditional = (t: Flat, n: number): boolean => n > 0 && conditionals(t)[n] === 1;

const DIRECTIVES: ReadonlySet<string> = new Set(["#if", "#elif", "#else", "#endif"]);

const directiveStarts = perTree((t: Flat): number[] =>
    nodesWhere(t, (n) => !t.named[n] && DIRECTIVES.has(t.type[n]))
        .map((n) => t.start[n])
        .sort((a, b) => a - b)
);

/** The index of the last directive starting at or before an offset, -1 for none; `lineAt` does the binary search. */
const directiveBefore = (t: Flat, offset: number): number => {
    const starts = directiveStarts(t);
    return starts.length > 0 && starts[0] <= offset ? lineAt(starts, offset) - 1 : -1;
};

/** Whether a node holds a conditional directive: what it is depends on the build. */
export const holdsDirective = (t: Flat, n: number): boolean => n >= 0 && directiveBefore(t, t.end[n] - 1) > directiveBefore(t, t.start[n] - 1);

/** Whether a declaration is a top-level type, a namespace's, or a member of such a type: a card can stand for it. */
export const isMember = (t: Flat, n: number): boolean => {
    const p = holder(t, n);
    if (p < 0) return false;
    if (t.type[p] === "compilation_unit") return true;
    if (t.type[p] !== "declaration_list") return false;
    const owner = holder(t, p);
    return t.type[owner] === "namespace_declaration" || (TYPE_DECLARATIONS.has(t.type[owner]) && t.type[owner] !== "enum_declaration" && isMember(t, owner));
};

export const modifiers = (t: Flat, decl: number): string[] => namedChildren(t, decl).flatMap((c) => (t.type[c] === "modifier" ? [textOf(t, c)] : []));

export const hasModifier = (t: Flat, decl: number, word: string): boolean => modifiers(t, decl).includes(word);

/** Whether a declaration's header (all but its body) holds an `#if`: some builds write it otherwise. */
export const headerIf = (t: Flat, decl: number): boolean => children(t, decl).some((c) => t.field[c] !== "body" && (CONDITIONAL.has(t.type[c]) || holdsDirective(t, c)));

export const dotted = (t: Flat, n: number): string[] => {
    if (n < 0) return [];
    if (t.type[n] === "qualified_name") return [...dotted(t, child(t, n, "qualifier")), ...dotted(t, child(t, n, "name"))];
    if (t.type[n] === "generic_name") return dotted(t, namedChildren(t, n)[0] ?? -1);
    return [bare(textOf(t, n))];
};

const typeArgumentList = (t: Flat, n: number): number => (t.type[n] === "generic_name" ? childOfType(t, n, "type_argument_list") : -1);

export const typeArgs = (t: Flat, n: number): number[] => namedChildren(t, typeArgumentList(t, n));

/** How many type arguments a name takes: `Foo<int>` one, the unbound `Foo<,>` two (its list holds commas alone). */
export const arityOf = (t: Flat, n: number): number => {
    const list = typeArgumentList(t, n);
    if (list < 0) return 0;
    const written = namedChildren(t, list).length;
    return written > 0 ? written : textOf(t, list).split(",").length;
};

export const typeParams = (t: Flat, decl: number): string[] => namedChildren(t, fieldOr(t, decl, "type_parameters", "type_parameter_list")).map((p) => bare(textOf(t, child(t, p, "name"))));

/** `optional`: a default value or `[Optional]`; `params`: takes the arguments left; `arglist`: `__arglist`, which takes any. */
export type Param = { name: string; type: number; mode: "" | "ref" | "out" | "in" | "ref readonly"; optional: boolean; params: boolean; arglist: boolean };

const modeOf = (mods: readonly string[]): Param["mode"] => {
    if (mods.includes("out")) return "out";
    if (mods.includes("ref")) return mods.includes("readonly") ? "ref readonly" : "ref";
    return mods.includes("in") ? "in" : "";
};

const paramOf = (t: Flat, c: number): Param => {
    const parts = namedChildren(t, c);
    const value = parts.find((x) => t.field[x] === "" && t.type[x] !== "modifier" && t.type[x] !== "attribute_list");
    const mods = parts.filter((m) => t.type[m] === "modifier").map((m) => textOf(t, m));
    const optional = value !== undefined || parts.some((x) => t.type[x] === "attribute_list" && /\bOptional(Attribute)?\b/.test(textOf(t, x)));
    const name = bare(textOf(t, child(t, c, "name")));
    return { name, type: child(t, c, "type"), mode: modeOf(mods), optional, params: false, arglist: name === "__arglist" };
};

/** The `params` parameter named by `name`: tree-sitter writes its type and name straight in the list, its type the last one `before` it. */
const paramsParam = (t: Flat, before: readonly number[], name: number): Param => ({
    name: bare(textOf(t, name)),
    type: before.findLast((x) => t.field[x] === "type") ?? -1,
    mode: "",
    optional: false,
    params: true,
    arglist: false,
});

export const paramsOf = (t: Flat, list: number): Param[] =>
    children(t, list).flatMap((c, i, all) => {
        if (t.type[c] === "parameter") return [paramOf(t, c)];
        return t.field[c] === "name" ? [paramsParam(t, all.slice(0, i), c)] : [];
    });

export const parameterList = (t: Flat, decl: number): number => fieldOr(t, decl, "parameters", "parameter_list");

/** Expressions that may start a `?.` chain: any other there is tree-sitter's misreading (`(T)x?.y`, `a == b?.c`), whose `?.` belongs to a part of it. */
export const PRIMARY: ReadonlySet<string> = new Set([
    "identifier", "this", "base", "generic_name", "member_access_expression", "invocation_expression", "element_access_expression", "conditional_access_expression", "parenthesized_expression",
    "object_creation_expression", "implicit_object_creation_expression", "array_creation_expression", "implicit_array_creation_expression", "anonymous_object_creation_expression", "tuple_expression",
    "typeof_expression", "sizeof_expression", "default_expression", "checked_expression",
    "postfix_unary_expression", "string_literal", "verbatim_string_literal", "raw_string_literal", "interpolated_string_expression", "character_literal", "integer_literal", "real_literal", "boolean_literal",
]);

/** The receiver of a `?.` access: the conditional access's condition, where C# reads it so; else -1. */
export const conditionOf = (t: Flat, access: number): number => {
    const c = child(t, access, "condition");
    return c >= 0 && PRIMARY.has(t.type[c]) ? c : -1;
};

const TIGHT: ReadonlySet<string> = new Set([...PRIMARY, "prefix_unary_expression", "cast_expression", "await_expression", "null_literal", "predefined_type"]);

/** Whether an expression binds at least as tightly as a unary one: an operator's left operand that tree-sitter didn't take from a looser one (`a ?? b as T`). */
export const tight = (t: Flat, n: number): boolean => TIGHT.has(t.type[n]);

const SWALLOWING: ReadonlySet<string> = new Set(["binary_expression", "conditional_expression", "assignment_expression", "lambda_expression", "conditional_access_expression", "query_expression", "switch_expression"]);

/** Whether a pattern may hold operators that follow it (`x is null && y`, `x is < 0 ? a : b`): tree-sitter's patterns take them in. */
export const swallows = (t: Flat, pattern: number): boolean => pattern >= 0 && subtree(t, pattern).slice(1).some((n) => SWALLOWING.has(t.type[n]));

export const initializerOf = (t: Flat, declarator: number): number => namedChildren(t, declarator).find((c) => t.field[c] === "" && t.type[c] !== "bracketed_argument_list" && t.type[c] !== "tuple_pattern") ?? -1;

/** `var`: a type to infer, never one written. */
export const isVar = (t: Flat, type: number): boolean => type >= 0 && (t.type[type] === "implicit_type" || (t.type[type] === "identifier" && textOf(t, type) === "var"));

export const isNameof = (t: Flat, invocation: number): boolean => {
    const fn = child(t, invocation, "function");
    return t.type[fn] === "identifier" && textOf(t, fn) === "nameof";
};

const ARG_MODIFIERS = ["ref", "out", "in"] as const;

export type ArgMod = (typeof ARG_MODIFIERS)[number] | "";

type Arg = { expr: number; mod: ArgMod; name: string | null };

export const argsOf = (t: Flat, list: number): Arg[] =>
    namedChildren(t, list)
        .filter((a) => t.type[a] === "argument")
        .map((a) => {
            const name = child(t, a, "name");
            const expr = namedChildren(t, a).filter((c) => c !== name).pop() ?? -1;
            const mod = ARG_MODIFIERS.find((m) => hasToken(t, a, m)) ?? "";
            return { expr, mod, name: name >= 0 ? bare(textOf(t, name)) : null };
        });

export const argumentList = (t: Flat, n: number): number => fieldOr(t, n, "arguments", "argument_list");
