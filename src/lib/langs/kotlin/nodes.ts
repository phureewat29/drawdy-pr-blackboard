import { attempt } from "../../../vendor/es-toolkit.ts";
import { ancestorOfType, ancestors, child, childOfType, children, closest, hasToken, namedChildren, textOf, tokenOf, tokensOf, type Flat } from "../../engine/syntax.ts";

/** A name as Kotlin compares it: `\`a b\`` is `a b`. */
const bare = (s: string): string => (s.length > 1 && s[0] === "`" && s.endsWith("`") ? s.slice(1, -1) : s);

export const nameOf = (t: Flat, n: number): string => bare(textOf(t, n));

export const modifiersOf = (t: Flat, n: number): Set<string> => {
    const m = childOfType(t, n, "modifiers");
    return new Set(m < 0 ? [] : namedChildren(t, m).filter((c) => t.type[c] !== "annotation").map((c) => textOf(t, c)));
};

/** `fun interface` is an interface. */
export const classKind = (t: Flat, n: number): "class" | "interface" | "enum" | "annotation" => {
    if (hasToken(t, n, "interface")) return "interface";
    const mods = modifiersOf(t, n);
    if (mods.has("enum")) return "enum";
    return mods.has("annotation") ? "annotation" : "class";
};

/** `f(a) {}` reads as one call. */
export type Call = { node: number; callee: number; typeArgs: number; args: number[]; lambda: number };

export const callOf = (t: Flat, n: number): Call | null => {
    if (t.type[n] !== "call_expression") return null;
    const first = namedChildren(t, n)[0] ?? -1;
    const lambda = childOfType(t, n, "annotated_lambda");
    // `f(a) { }`: tree-sitter nests the call with arguments inside the one with the lambda.
    const nested = t.type[first] === "call_expression" && childOfType(t, n, "value_arguments") < 0 && childOfType(t, n, "type_arguments") < 0 && lambda >= 0 && childOfType(t, first, "annotated_lambda") < 0;
    const head = nested ? first : n;
    return { node: n, callee: nested ? (namedChildren(t, first)[0] ?? -1) : first, typeArgs: childOfType(t, head, "type_arguments"), args: valueArgs(t, childOfType(t, head, "value_arguments")), lambda };
};

export const valueArgs = (t: Flat, vargs: number): number[] => (vargs >= 0 ? namedChildren(t, vargs).filter((c) => t.type[c] === "value_argument") : []);

/** The call_expression whose callee a node is, through `f(a) {}`'s nesting, or -1. */
export const callAround = (t: Flat, callee: number): number => {
    const p = t.parent[callee];
    if (p < 0 || t.type[p] !== "call_expression" || namedChildren(t, p)[0] !== callee) return -1;
    // The inner call of `f(a) {}` is the outer one's head.
    const pp = t.parent[p];
    if (pp >= 0 && t.type[pp] === "call_expression" && namedChildren(t, pp)[0] === p && childOfType(t, p, "annotated_lambda") < 0 && childOfType(t, pp, "annotated_lambda") >= 0 && childOfType(t, pp, "value_arguments") < 0) return pp;
    return p;
};

/** The call a lambda is passed to, and the argument it is (-1: the trailing lambda); null for any other lambda, or a named argument. */
export const lambdaSlot = (t: Flat, lam: number): { call: Call; position: number } | null => {
    const p = t.parent[lam];
    const holder = t.type[p] === "annotated_lambda" || t.type[p] === "labeled_expression" ? t.parent[p] : p;
    if (t.type[holder] === "call_expression") {
        const call = callOf(t, holder);
        // The head of `f(a) {}` is nested: the lambda belongs to the outer call.
        return call && call.lambda >= 0 ? { call, position: -1 } : null;
    }
    if (t.type[holder] !== "value_argument") return null;
    const c = t.parent[t.parent[holder]];
    const outer = t.type[c] === "call_expression" ? callAround(t, namedChildren(t, c)[0]) : -1;
    const call = callOf(t, outer >= 0 ? outer : c);
    return call && argOf(t, holder).name === null ? { call, position: call.args.indexOf(holder) } : null;
};

/** `op`: `.`, `?.` or `::`. */
export type Nav = { receiver: number; op: string; name: number };

export const navOf = (t: Flat, n: number): Nav | null => {
    if (t.type[n] !== "navigation_expression") return null;
    const kids = namedChildren(t, n);
    if (kids.length !== 2 || t.type[kids[1]] !== "identifier") return null;
    const op = tokensOf(t, n).findLast((x) => x === "." || x === "?." || x === "::");
    return op ? { receiver: kids[0], op, name: kids[1] } : null;
};

export const argOf = (t: Flat, a: number): { name: string | null; spread: boolean; value: number } => {
    const kids = namedChildren(t, a);
    const named = hasToken(t, a, "=") && kids.length >= 2 && t.type[kids[0]] === "identifier";
    const value = named ? kids[1] : (kids[0] ?? -1);
    return { name: named ? nameOf(t, kids[0]) : null, spread: value >= 0 && t.type[value] === "spread_expression", value };
};

export const typeParts = (t: Flat, n: number): { name: number; args: number }[] => {
    const out: { name: number; args: number }[] = [];
    // hot path: asked at every written type; as a `reduce`, typeParts over the corpus's Kotlin types took twice as long (0.7 to 1.4 ms).
    for (const c of namedChildren(t, n)) {
        if (t.type[c] === "identifier") out.push({ name: c, args: -1 });
        if (t.type[c] === "type_arguments" && out.length > 0) out[out.length - 1].args = c;
    }
    return out;
};

const TYPE_WRAPPERS: ReadonlySet<string> = new Set(["nullable_type", "parenthesized_type", "non_nullable_type"]);

/** A type node without nullability, parentheses and annotations: `(Foo)?` is `Foo`. */
export const stripType = (t: Flat, n: number): number => (n >= 0 && TYPE_WRAPPERS.has(t.type[n]) ? stripType(t, namedChildren(t, n).find((c) => t.type[c] !== "type_modifiers") ?? -1) : n);

export const nullable = (t: Flat, n: number): boolean => n >= 0 && (t.type[n] === "nullable_type" || (t.type[n] === "parenthesized_type" && nullable(t, namedChildren(t, n)[0] ?? -1)));

export const hasTypeArgs = (t: Flat, node: number): boolean => {
    const x = stripType(t, node);
    return x >= 0 && t.type[x] === "user_type" && typeParts(t, x).some((part) => part.args >= 0);
};

export const TYPE_NODES: ReadonlySet<string> = new Set(["user_type", "nullable_type", "function_type", "parenthesized_type", "non_nullable_type", "dynamic"]);

export const typeChild = (t: Flat, n: number): number => namedChildren(t, n).find((y) => TYPE_NODES.has(t.type[y])) ?? -1;

export const annotationName = (t: Flat, a: number): string => {
    const inner = namedChildren(t, a).find((c) => t.type[c] === "user_type" || t.type[c] === "constructor_invocation") ?? -1;
    const ut = inner >= 0 && t.type[inner] === "constructor_invocation" ? childOfType(t, inner, "user_type") : inner;
    if (ut < 0) return "";
    const parts = typeParts(t, ut);
    return parts.length ? nameOf(t, parts[parts.length - 1].name) : "";
};

/** A node is within itself. */
export const within = (t: Flat, n: number, outer: number): boolean => outer >= 0 && closest(t, n, (x) => x === outer) >= 0;

export const FUNCTIONS: ReadonlySet<string> = new Set(["function_declaration", "anonymous_function", "secondary_constructor", "getter", "setter", "anonymous_initializer", "lambda_literal"]);
/** The code a cast stays in: the functions but lambdas, which may run in place. */
const CODE_OWNERS: ReadonlySet<string> = new Set([...FUNCTIONS].filter((type) => type !== "lambda_literal"));
export const CLASS_LIKE: ReadonlySet<string> = new Set(["class_declaration", "object_declaration", "companion_object", "object_literal", "enum_entry"]);
const SCOPE_OWNERS: ReadonlySet<string> = new Set([...FUNCTIONS, ...CLASS_LIKE, "source_file"]);

/** Whether a node is inside a function's or a lambda's body (a local declaration). */
export const inBody = (t: Flat, n: number): boolean => {
    const owner = ancestorOfType(t, n, SCOPE_OWNERS);
    return owner >= 0 && FUNCTIONS.has(t.type[owner]);
};

export const innermostCode = (t: Flat, n: number): number => ancestorOfType(t, n, CODE_OWNERS);

const BODIES: ReadonlySet<string> = new Set(["class_body", "enum_class_body"]);

/**
 * Where a node sits in a class-like declaration: its body; its constructor part (the primary constructor, a
 * supertype's constructor arguments, a delegate after `by`), which sees the class's nested classes and its static
 * scope's companions, not its instance; or the rest of its header (the supertypes' names, annotations, type
 * parameters: they see neither).
 */
export const placeIn = (t: Flat, cls: number, n: number): "body" | "ctor" | "header" => {
    const part = closest(t, n, (x) => t.parent[x] === cls);
    if (part < 0 || BODIES.has(t.type[part])) return "body";
    const ty = t.type[part];
    if (ty === "primary_constructor") return "ctor";
    if (ty !== "delegation_specifiers" && ty !== "delegation_specifier") return "header";
    const ctorArgs = (y: number): boolean => {
        const p = t.parent[y];
        return (t.type[y] === "value_arguments" && t.type[p] === "constructor_invocation") || (t.type[p] === "explicit_delegation" && !TYPE_NODES.has(t.type[y]));
    };
    return closest(t, n, (y) => y === part || ctorArgs(y)) === part ? "header" : "ctor";
};

/**
 * Whether code in a class sees its primary constructor's parameters: their defaults, the supertypes' arguments, and in
 * the body an `init` block or a property's initializer or delegate, with the lambdas and objects in them; not a member
 * function, an accessor, a nested class, an enum entry or a secondary constructor, where a `val` parameter's name is
 * the property's.
 */
export const seesParams = (t: Flat, cls: number, n: number): boolean => {
    const path = [n, ...ancestors(t, n)];
    const i = path.findIndex((y) => {
        const p = t.parent[y];
        return p < 0 || p === cls || (BODIES.has(t.type[p]) && t.parent[p] === cls);
    });
    const y = path[i];
    const p = t.parent[y];
    if (p < 0) return false;
    if (p === cls) return true;
    const below = i > 0 ? path[i - 1] : -1;
    return t.type[y] === "anonymous_initializer" || (t.type[y] === "property_declaration" && t.type[below] !== "getter" && t.type[below] !== "setter");
};

/** The last receiver type a header writes before the child that `ends` it: `fun T.f()`'s, `fun T.() {}`'s, or -1. */
export const receiverBefore = (t: Flat, x: number, ends: (c: number) => boolean): number => {
    const kids = children(t, x);
    const end = kids.findIndex(ends);
    return kids.slice(0, end < 0 ? kids.length : end).findLast((c) => t.type[c] === "user_type" || t.type[c] === "nullable_type") ?? -1;
};

export const classParams = (t: Flat, cls: number): number[] => {
    const pc = childOfType(t, cls, "primary_constructor");
    const list = pc >= 0 ? childOfType(t, pc, "class_parameters") : -1;
    return list >= 0 ? namedChildren(t, list).filter((p) => t.type[p] === "class_parameter") : [];
};

export const initOf = (t: Flat, d: number): number => {
    const kids = children(t, d);
    const eq = kids.findIndex((y) => !t.named[y] && t.type[y] === "=");
    return eq < 0 ? -1 : (kids.slice(eq + 1).find((y) => t.named[y]) ?? -1);
};

/** An expression without parentheses, `!!` and a prefix operator (tree-sitter reads `!x.f()` as `(!x).f()`). */
export const unwrap = (t: Flat, e: number): number => (e >= 0 && (t.type[e] === "parenthesized_expression" || t.type[e] === "unary_expression") ? unwrap(t, namedChildren(t, e)[0] ?? -1) : e);

export const lastName = (t: Flat, x: number): string | null => {
    if (t.type[x] === "identifier") return nameOf(t, x);
    if (t.type[x] === "this_expression") return "this";
    const nav = navOf(t, x);
    return nav && nav.op !== "::" ? nameOf(t, nav.name) : null;
};

export const operatorOf = (t: Flat, x: number): string => {
    const o = child(t, x, "operator");
    return o >= 0 ? textOf(t, o) : "";
};

const UNARY: ReadonlyMap<string, string> = new Map([
    ["-", "unaryMinus"],
    ["+", "unaryPlus"],
    ["!", "not"],
    ["++", "inc"],
    ["--", "dec"],
]);

/**
 * The call an operator or an infix name makes at a node, as `recv.name(args)`: `x isA T`, `x in box`
 * (`box.contains(x)`), `in box` of a `when` entry (the subject aside), `a..b`, `-x`, `for (i in xs)`
 * (`xs.iterator()`), `val (a, b) = x` (`x.component1()` and on: name `component`). A prefix operator tree-sitter read
 * onto a receiver (`!x.f()` as `(!x).f()`) applies to the whole chain. Null for none.
 */
export const opCallOf = (t: Flat, x: number): { name: string; recv: number; args: number[] } | null => {
    const kids = namedChildren(t, x);
    switch (t.type[x]) {
        case "infix_expression":
            return kids.length === 3 && t.type[kids[1]] === "identifier" ? { name: nameOf(t, kids[1]), recv: kids[0], args: [kids[2]] } : null;
        case "in_expression":
            return kids.length === 2 ? { name: "contains", recv: kids[1], args: [kids[0]] } : null;
        case "range_test":
            return kids.length === 1 ? { name: "contains", recv: kids[0], args: [] } : null;
        case "range_expression":
            return kids.length === 2 ? { name: hasToken(t, x, "..<") ? "rangeUntil" : "rangeTo", recv: kids[0], args: [kids[1]] } : null;
        case "unary_expression": {
            const name = UNARY.get(operatorOf(t, x));
            if (!name) return null;
            const top = chainTop(t, x);
            return { name, recv: top === x ? child(t, x, "argument") : top, args: [] };
        }
        case "for_statement": {
            const at = tokenOf(t, x, "in");
            const iter = kids.find((c) => at >= 0 && t.start[c] > t.start[at]) ?? -1;
            return iter >= 0 ? { name: "iterator", recv: iter, args: [] } : null;
        }
        case "property_declaration": {
            const init = initOf(t, x);
            return childOfType(t, x, "multi_variable_declaration") >= 0 && init >= 0 ? { name: "component", recv: init, args: [] } : null;
        }
    }
    return null;
};

const chainTop = (t: Flat, x: number): number => {
    const p = t.parent[x];
    return p >= 0 && /^(navigation|call|indexing)_expression$/.test(t.type[p]) && namedChildren(t, p)[0] === x ? chainTop(t, p) : x;
};

const ANNOTATION_OR_CODE: ReadonlySet<string> = new Set(["annotation", ...FUNCTIONS]);
const NOT_READ: ReadonlySet<string> = new Set(["user_type", "variable_declaration", "parameter", "class_parameter", "function_declaration", "type_alias", "label", "this_expression", "super_expression", "callable_reference", "annotation", "constructor_invocation", "type_parameter", "call_expression", "class_declaration", "object_declaration", "enum_entry", "lambda_parameters"]);

/**
 * Whether an identifier reads a value by its name alone: not a member's name after a dot, nor a name of `NOT_READ`,
 * nor a literal tree-sitter reads as one (`null`, `true`), nor code in an annotation (never run), nor a call with type
 * arguments tree-sitter read as comparisons (`(f < T) > {}`: f, T).
 */
export const valueRead = (t: Flat, x: number): boolean => {
    const p = t.parent[x];
    if (p < 0 || NOT_READ.has(t.type[p]) || /^(null|true|false|break|continue)$/.test(textOf(t, x))) return false;
    const around = ancestorOfType(t, x, ANNOTATION_OR_CODE);
    if (around >= 0 && t.type[around] === "annotation") return false;
    if (t.type[p] === "binary_expression" && operatorOf(t, p) === "<" && t.parent[p] >= 0 && genericRead(t, t.parent[p])) return false;
    if (t.type[p] === "navigation_expression") return namedChildren(t, p)[0] === x;
    if (t.type[p] === "value_argument") return !hasToken(t, p, "=") || namedChildren(t, p)[0] !== x;
    return t.type[p] !== "infix_expression" || namedChildren(t, p)[1] !== x;
};

/** Whether a binary expression is a call with type arguments tree-sitter read as comparisons: `(f < T) > (x)`. */
export const genericRead = (t: Flat, x: number): boolean => {
    const left = child(t, x, "left");
    return operatorOf(t, x).startsWith(">") && left >= 0 && t.type[left] === "binary_expression" && operatorOf(t, left) === "<";
};

const LITERALS: ReadonlyMap<string, readonly string[]> = new Map([
    ["string_literal", ["String", "CharSequence", "Comparable", "Any"]],
    ["multiline_string_literal", ["String", "CharSequence", "Comparable", "Any"]],
    ["character_literal", ["Char", "Comparable", "Any"]],
]);

/** Whether an integer literal's digits (`0x…`, `0b…`, decimal) are above a bound; unreadable ones are. */
const beyond = (digits: string, bound: bigint): boolean => {
    const [, value] = attempt(() => BigInt(digits.replace(/^0[bB]/, "0b").replace(/^0[xX]/, "0x")));
    return value === null || value > bound;
};

/**
 * The standard types a literal may be, the one it is without an expected type first: `1` an Int (a Long when too
 * big), or a Long, a Short or a Byte a parameter asks for; `1L` a Long; `1u` an unsigned one (`1uL` a ULong); `1.0` a
 * Double, `1f` a Float. Null for no literal.
 */
export const literalTypes = (t: Flat, v: number): readonly string[] | null => {
    const ty = t.type[v];
    const known = LITERALS.get(ty);
    if (known) return known;
    const s = textOf(t, v).replace(/_/g, "");
    if (ty === "float_literal") return /[fF]$/.test(s) ? ["Float", "Number", "Comparable", "Any"] : ["Double", "Number", "Comparable", "Any"];
    if (ty !== "number_literal") return null;
    if (/[uU][lL]$/.test(s)) return ["ULong", "Comparable", "Any"];
    if (/[uU]$/.test(s)) return beyond(s.slice(0, -1), 0xffffffffn) ? ["ULong", "Comparable", "Any"] : ["UInt", "ULong", "UShort", "UByte", "Comparable", "Any"];
    if (/[lL]$/.test(s)) return ["Long", "Number", "Comparable", "Any"];
    return beyond(s, 0x7fffffffn) ? ["Long", "Number", "Comparable", "Any"] : ["Int", "Long", "Short", "Byte", "Number", "Comparable", "Any"];
};

export const outermostAbove = (t: Flat, n: number, types: ReadonlySet<string>): number => {
    const inner = ancestorOfType(t, n, types);
    if (inner < 0) return -1;
    const outer = outermostAbove(t, inner, types);
    return outer >= 0 ? outer : inner;
};
