/**
 * Function definitions are read from the tree, since `tags.scm`'s function captures mark a declarator, which a
 * prototype has too. A declaration outside a class body or the top level is no unit. The grammars read no
 * preprocessor, so a conditional whose branches each open a brace, or a macro read as part of a definition, can move
 * where a unit seems to start or end: one whose range the parser can't vouch for is no unit (`trusted`).
 */

import type { FoundUnit } from "../../engine/rule-table.ts";
import { afterSubtree, child, children, nodesWhere, textOf, type Flat } from "../../engine/syntax.ts";
import { NEXT_BRANCH, OPENS_CONDITIONAL } from "./preproc.ts";

/** Nodes a declaration can sit in and still be at the top level or a class's member. */
const TRANSPARENT = new Set([
    "translation_unit", "declaration", "field_declaration", "template_declaration", "friend_declaration", "linkage_specification", "declaration_list", "namespace_definition",
    "preproc_if", "preproc_ifdef", "preproc_else", "preproc_elif", "preproc_elifdef",
]);
/** Maps, not objects: a node's type may be `constructor`. */
const RECORDS = new Map([["struct_specifier", "struct"], ["class_specifier", "class"], ["union_specifier", "union"]]);
const TYPES = new Map([...RECORDS, ["enum_specifier", "enum"]]);

/** The record (struct, class or union) whose body holds a declaration, or -1 at the top level; null where it is no member of either. */
const holder = (t: Flat, n: number): number | null => {
    const p = t.parent[n];
    if (p < 0) return null;
    const ty = t.type[p];
    if (ty === "field_declaration_list") return RECORDS.has(t.type[t.parent[p]]) ? t.parent[p] : null;
    if (ty === "translation_unit") return -1;
    return TRANSPARENT.has(ty) ? holder(t, p) : null;
};

/** At the top level, or a member of a named record that is. */
const isMember = (t: Flat, n: number): boolean => {
    const h = holder(t, n);
    return h === -1 || (h !== null && child(t, h, "name") >= 0 && isMember(t, h));
};

const withTemplates = (t: Flat, n: number): number => {
    const p = t.parent[n];
    return p >= 0 && t.type[p] === "template_declaration" ? withTemplates(t, p) : n;
};

const NAMES = new Set(["identifier", "field_identifier", "qualified_identifier", "destructor_name", "operator_name", "template_function", "operator_cast"]);
const WRAPPERS = new Set(["pointer_declarator", "reference_declarator", "function_declarator", "attributed_declarator", "parenthesized_declarator"]);

/** `&f(…)` holds `f(…)` in no field. */
const innerDeclarator = (t: Flat, x: number): number => {
    const field = child(t, x, "declarator");
    if (field >= 0) return field;
    return children(t, x).find((c) => t.named[c] && (WRAPPERS.has(t.type[c]) || NAMES.has(t.type[c]))) ?? -1;
};

/** `parameters`: one of the wrappers is a function's declarator. */
const unwrapped = (t: Flat, x: number, parameters = false): { x: number; parameters: boolean } =>
    x >= 0 && WRAPPERS.has(t.type[x]) ? unwrapped(t, innerDeclarator(t, x), parameters || t.type[x] === "function_declarator") : { x, parameters };

/** A qualified name's last name and the scope right before it (`A::B::f`: `f`, `A::B`); -1 for no scope. */
const unqualified = (t: Flat, x: number, scope = -1): { x: number; scope: number } | null => {
    if (t.type[x] !== "qualified_identifier") return { x, scope };
    const name = child(t, x, "name");
    return name < 0 ? null : unqualified(t, name, child(t, x, "scope"));
};

const NAME_NODE: Readonly<Partial<Record<string, (t: Flat, x: number) => number>>> = {
    identifier: (_, x) => x,
    field_identifier: (_, x) => x,
    destructor_name: (_, x) => x,
    operator_name: (_, x) => x,
    template_function: (t, x) => child(t, x, "name"),
    operator_cast: (t, x) => child(t, x, "type"),
};

/** `scope`: what the name is qualified with (`A::f`), or -1. */
const functionName = (t: Flat, def: number): { name: number; scope: number } | null => {
    const { x, parameters } = unwrapped(t, child(t, def, "declarator"));
    // A definition with no parameter list is no function: `class EXPORT Name {` reads as one, named Name.
    if (x < 0 || !(parameters || t.type[x] === "operator_cast" || t.type[x] === "qualified_identifier")) return null;
    const named = unqualified(t, x);
    if (!named || (!parameters && t.type[named.x] !== "operator_cast")) return null;
    const name = NAME_NODE[t.type[named.x]]?.(t, named.x) ?? -1;
    return name >= 0 ? { name, scope: named.scope } : null;
};

/** What holds no brace a compiler reads, each a token: a directive (its name caught) with the lines it continues, a comment, a raw string, a string, a character. And the braces. */
const C_TOKENS = /^[ \t]*#[ \t]*(\w*)(?:\\\r?\n|[^\n])*|\/\/[^\n]*|\/\*(?:[^*]|\*(?!\/))*(?:\*\/)?|R"([^()\\\s]{0,16})\([\s\S]*?\)\2"|"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|[{}]/gm;

/** Where a span's two readings stand: whether each open conditional's current branch is read in each, and each one's brace depth. */
type Braces = { open: readonly (readonly [boolean, boolean])[]; depth: readonly [number, number] };
const NO_BRACES: Braces = { open: [], depth: [0, 0] };

/** The readings after a token, or null where they no longer balance: a depth below zero, or a conditional switched or closed with none open. */
const bracesAfter = (s: Braces, token: string, directive: string): Braces | null => {
    if (token === "{" || token === "}") {
        const step = token === "{" ? 1 : -1;
        const depth = [s.open.every((c) => c[0]) ? s.depth[0] + step : s.depth[0], s.open.every((c) => c[1]) ? s.depth[1] + step : s.depth[1]] as const;
        return depth[0] < 0 || depth[1] < 0 ? null : { open: s.open, depth };
    }
    if (OPENS_CONDITIONAL.test(directive)) return { open: [...s.open, [true, false]], depth: s.depth };
    if (NEXT_BRANCH.test(directive)) return s.open.length === 0 ? null : { open: [...s.open.slice(0, -1), [false, directive === "else"]], depth: s.depth };
    if (directive === "endif") return s.open.length === 0 ? null : { open: s.open.slice(0, -1), depth: s.depth };
    return s;
};

/**
 * Whether a span's braces balance as a compiler would read it under two sets of macros: every conditional's first
 * branch taken, and every one's `#else` (none, without one). A conditional that opens or closes outside the span
 * tangles it with the code around it: no balance.
 */
const bracesBalance = (text: string, from: number, to: number): boolean => {
    let s = NO_BRACES;
    // hot path: a one-pass state machine over the span's tokens, the readings its state.
    for (const [token, directive] of text.slice(from, to).matchAll(C_TOKENS)) {
        const next = bracesAfter(s, token, directive);
        if (!next) return false;
        s = next;
    }
    return s.open.length === 0 && s.depth[0] === 0 && s.depth[1] === 0;
};

const missingBrace = (t: Flat, node: number): boolean => {
    // hot path: a scan of every node of each definition; as subtree(t, node).some(…), which builds the list of them, the units pass ran 3–8% slower.
    for (let i = node, last = afterSubtree(t, node); i < last; i++) if (t.type[i] === "}" && t.start[i] === t.end[i]) return true;
    return false;
};

/**
 * Whether the parser's range for a definition can be trusted: its closing brace is no MISSING one; it starts on no
 * line a macro definition continues; no blank line splits it before its body (a macro call above it, read as its
 * type); and its braces balance in both readings of its conditionals.
 */
const trusted = (t: Flat, outer: number, node: number): boolean => {
    if (missingBrace(t, node)) return false;
    const start = t.start[outer];
    const end = Math.max(t.end[outer], t.end[node]);
    const lineStart = t.text.lastIndexOf("\n", start - 1);
    if (lineStart > 0 && /\\\r?$/.test(t.text.slice(t.text.lastIndexOf("\n", lineStart - 1) + 1, lineStart))) return false;
    const type = child(t, node, "type");
    const own = child(t, node, "body");
    const body = own < 0 && type >= 0 ? child(t, type, "body") : own;
    if (/\n[ \t]*\r?\n/.test(t.text.slice(start, body >= 0 ? t.start[body] : t.end[node]))) return false;
    return bracesBalance(t.text, start, end);
};

export const typeUnit = (t: Flat, capture: string, node: number): FoundUnit | null => {
    const ty = t.type[node];
    if (capture === "definition.type" && ty === "type_definition") {
        const name = child(t, node, "declarator");
        return t.type[name] === "type_identifier" && isMember(t, node) && trusted(t, node, node) ? { kind: "type", nameNode: name, outer: node } : null;
    }
    if (!TYPES.has(ty) || child(t, node, "body") < 0 || child(t, node, "name") < 0 || t.type[t.parent[node]] === "type_definition" || !isMember(t, node)) return null;
    const outer = withTemplates(t, node);
    return trusted(t, outer, node) ? { kind: RECORDS.has(ty) ? "class" : "type", nameNode: child(t, node, "name"), outer } : null;
};

/** Units `tags.scm` doesn't define: every function definition, and a named union with a body (it captures only a declaration whose type is a union). */
export const functionUnits = (t: Flat): (FoundUnit & { node: number })[] =>
    nodesWhere(t, (n) => t.type[n] === "function_definition" || t.type[n] === "union_specifier").flatMap((n) => {
        if (t.type[n] === "union_specifier") {
            const u = typeUnit(t, "definition.class", n);
            return u ? [{ ...u, node: n }] : [];
        }
        const named = functionName(t, n);
        const outer = withTemplates(t, n);
        return named && isMember(t, n) && trusted(t, outer, n) ? [{ kind: "function" as const, nameNode: named.name, outer, node: n }] : [];
    });

/** The last segment of a name, without template arguments: `ns::Box<T>` is Box. */
const lastName = (t: Flat, n: number): string => {
    if (n >= 0 && (t.type[n] === "qualified_identifier" || t.type[n] === "template_type")) return lastName(t, child(t, n, "name"));
    return n >= 0 ? textOf(t, n) : "";
};

/** A unit's card name: `struct point`, `typedef node_t`, `Wallet::Get()` for a member or a qualified definition (a friend defined in a class is no member), `start()`. */
export const cardName = (t: Flat, u: { node: number; name: string }): string => {
    const ty = t.type[u.node];
    if (ty === "type_definition") return `typedef ${u.name}`;
    if (TYPES.has(ty)) return `${TYPES.get(ty)} ${u.name}`;
    const named = functionName(t, u.node);
    // A conversion operator is named by its type: `operator const char*`.
    const cast = named ? t.parent[named.name] : -1;
    const name = cast >= 0 && t.type[cast] === "operator_cast" ? t.text.slice(t.start[cast], t.start[child(t, cast, "declarator")]).trim() : u.name;
    const scope = named ? lastName(t, named.scope) : "";
    if (scope) return `${scope}::${name}()`;
    const h = t.type[t.parent[withTemplates(t, u.node)]] === "friend_declaration" ? null : holder(t, u.node);
    const owner = h !== null && h >= 0 ? lastName(t, child(t, h, "name")) : "";
    return owner ? `${owner}::${name}()` : `${name}()`;
};
