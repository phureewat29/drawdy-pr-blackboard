import { child, childOfType, namedChildren, textOf, type Flat } from "../../../engine/syntax.ts";

const FUNCTION_EXPRESSIONS: ReadonlySet<string> = new Set(["function_expression", "arrow_function", "generator_function", "function"]);
export const FUNCTIONS: ReadonlySet<string> = new Set([...FUNCTION_EXPRESSIONS, "function_declaration", "generator_function_declaration", "method_definition"]);
export const METHODS: ReadonlySet<string> = new Set(["method_definition", "method_signature", "abstract_method_signature"]);
const WRAPPERS = new Set(["parenthesized_expression", "as_expression", "satisfies_expression", "non_null_expression", "type_assertion"]);

export const outermost = (t: Flat, n: number, through: ReadonlySet<string>): number => (through.has(t.type[t.parent[n]]) ? outermost(t, t.parent[n], through) : n);

export const unwrap = (t: Flat, n: number): number => {
    if (n < 0 || !WRAPPERS.has(t.type[n])) return n;
    const inner = t.type[n] === "type_assertion" ? namedChildren(t, n).filter((c) => t.type[c] !== "type_arguments").pop() : namedChildren(t, n)[0];
    return inner === undefined ? n : unwrap(t, inner);
};

export const isFn = (t: Flat, n: number): boolean => n >= 0 && FUNCTION_EXPRESSIONS.has(t.type[n]);

/** The type `x as T` or `<T>x` asserts; -1 for `as const`, which keeps x's own. */
export const assertedType = (t: Flat, n: number): number => {
    if (t.type[n] === "type_assertion") {
        const args = namedChildren(t, n).find((c) => t.type[c] === "type_arguments");
        return args === undefined ? -1 : (namedChildren(t, args)[0] ?? -1);
    }
    const [, type] = namedChildren(t, n);
    return type === undefined || textOf(t, type) === "const" ? -1 : type;
};

/** The expression an object literal is the value of through parentheses, `satisfies` and `!`: the type assertion or the call that holds it, if one does. */
export const holderOf = (t: Flat, obj: number): number => {
    const p = t.parent[obj];
    if (p < 0) return obj;
    const type = t.type[p];
    if (type === "parenthesized_expression" || type === "satisfies_expression" || type === "non_null_expression") return holderOf(t, p);
    if (type === "as_expression" || type === "type_assertion") return p;
    return type === "arguments" ? t.parent[p] : obj;
};

/** The object literal a module-level initializer builds, directly or as a call's argument (`ObjectFreeze({...})`). */
export const objectOf = (t: Flat, expr: number): number => {
    const e = unwrap(t, expr);
    if (t.type[e] === "object") return e;
    if (t.type[e] !== "call_expression") return -1;
    const arg = namedChildren(t, child(t, e, "arguments")).find((a) => t.type[unwrap(t, a)] === "object");
    return arg === undefined ? -1 : unwrap(t, arg);
};

export const propName = (t: Flat, n: number): string => {
    if (n < 0) return "?";
    if (t.type[n] !== "string") return textOf(t, n);
    const fragment = childOfType(t, n, "string_fragment");
    return fragment >= 0 ? textOf(t, fragment) : "";
};

export const stringValue = (t: Flat, n: number): string | null => {
    if (t.type[n] === "string") return propName(t, n);
    if (t.type[n] === "template_string" && !namedChildren(t, n).some((c) => t.type[c] === "template_substitution")) return textOf(t, n).slice(1, -1);
    return null;
};

export const firstStringArgument = (t: Flat, call: number): string | null => {
    const first = namedChildren(t, child(t, call, "arguments"))[0];
    return first === undefined ? null : stringValue(t, first);
};

export const annotatedType = (t: Flat, n: number): number => {
    const annotation = child(t, n, "type");
    return annotation >= 0 ? (namedChildren(t, annotation)[0] ?? -1) : -1;
};

/** A class field's name: JavaScript's grammar calls it `property`, TypeScript's `name`. */
export const fieldName = (t: Flat, field: number): number => child(t, field, t.type[field] === "field_definition" ? "property" : "name");

export const assignmentIn = (t: Flat, statement: number): number => {
    const e = namedChildren(t, statement)[0];
    return e !== undefined && t.type[e] === "assignment_expression" ? e : -1;
};
