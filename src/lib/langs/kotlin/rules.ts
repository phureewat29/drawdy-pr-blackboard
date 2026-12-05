import type { Role, RulesImport, RuleTable, FoundUnit } from "../../engine/rule-table.ts";
import { child, childOfType, children, hasToken, inError, isComment, namedChildren, nextSibling, textOf, tokenOf, type Flat } from "../../engine/syntax.ts";
import { laidOut } from "../../engine/text-layout.ts";
import { argOf, callAround, navOf, receiverBefore } from "./nodes.ts";

/** tree-sitter-kotlin 1.1.0 ships no `tags.scm`. Changing this query or the card names changes the cards' ids. */
export const UNITS = String.raw`(class_declaration name: (identifier) @name) @definition.class
(object_declaration name: (identifier) @name) @definition.object
(companion_object) @definition.object
(function_declaration name: (identifier) @name) @definition.function
(secondary_constructor) @definition.constructor
`;

const TYPES: ReadonlySet<string> = new Set(["class_declaration", "object_declaration", "companion_object"]);
const BODIES: ReadonlySet<string> = new Set(["class_body", "enum_class_body"]);

/** The type declaration whose body holds a node, or -1: an object expression's body, an enum entry's, a block. */
const ownerOf = (t: Flat, n: number): number => {
    const body = t.parent[n];
    return body >= 0 && BODIES.has(t.type[body]) && TYPES.has(t.type[t.parent[body]]) ? t.parent[body] : -1;
};

const isMember = (t: Flat, n: number): boolean => {
    const p = t.parent[n];
    if (p >= 0 && t.type[p] === "source_file") return true;
    const owner = ownerOf(t, n);
    return owner >= 0 && isMember(t, owner);
};

/** The class a member is called through: a companion's members through the class around it. */
const callerType = (t: Flat, n: number): number => {
    const owner = ownerOf(t, n);
    const caller = owner >= 0 && t.type[owner] === "companion_object" ? ownerOf(t, owner) : owner;
    return caller >= 0 && t.type[caller] !== "companion_object" ? caller : -1;
};

const userTypeOf = (t: Flat, type: number): number => {
    if (type < 0 || t.type[type] !== "nullable_type") return type;
    const inner = t.first[type];
    return inner >= 0 && t.type[inner] === "user_type" ? inner : -1;
};

/** The type an extension function extends, by its last name without arguments (`Map.Entry<K, V>` is Entry), or -1. */
const receiverName = (t: Flat, fn: number): number => {
    const name = child(t, fn, "name");
    const receiver = userTypeOf(t, receiverBefore(t, fn, (c) => c === name));
    return receiver >= 0 ? (children(t, receiver).findLast((c) => t.type[c] === "identifier") ?? -1) : -1;
};

/** A unit's range is the parser's only when the code's layout agrees (`laidOut`). */
const agrees = laidOut({
    comments: new Set(["line_comment", "block_comment"]),
    strings: new Set(["string_literal", "multiline_string_literal", "character_literal"]),
    declares: /^(@|(?:public|private|internal|protected|open|override|abstract|final|sealed|data|enum|annotation|inner|value|inline|suspend|tailrec|operator|infix|external|expect|actual|const|lateinit|companion|fun|class|interface|object|constructor|init|val|var|typealias)\b)/,
});

const unitName = (t: Flat, node: number): number => {
    switch (t.type[node]) {
        case "companion_object":
            return child(t, node, "name") >= 0 ? child(t, node, "name") : tokenOf(t, node, "companion");
        case "secondary_constructor":
            return tokenOf(t, node, "constructor");
    }
    return child(t, node, "name");
};

const isEnum = (t: Flat, n: number): boolean => {
    const modifiers = t.first[n] >= 0 && t.type[t.first[n]] === "modifiers" ? t.first[n] : -1;
    return modifiers >= 0 && children(t, modifiers).some((c) => t.type[c] === "class_modifier" && textOf(t, c) === "enum");
};

const errorAfter = (t: Flat, n: number): boolean => {
    const next = nextSibling(t, n, (x) => isComment(t, x));
    return next >= 0 && t.type[next] === "ERROR";
};

const unit = (t: Flat, _capture: string, node: number): FoundUnit | null => {
    if (inError(t, node)) return null;
    const name = unitName(t, node);
    if (name < 0 || !isMember(t, node) || !agrees(t, node, t.end[node], t.start[name]) || errorAfter(t, node)) return null;
    const kind = t.type[node] === "function_declaration" || t.type[node] === "secondary_constructor" ? "function" : "class";
    return { kind, nameNode: name, outer: node };
};

const classWord = (t: Flat, n: number): string => {
    if (hasToken(t, n, "interface")) return "interface";
    return isEnum(t, n) ? "enum class" : "class";
};

const ownerName = (t: Flat, n: number): number => {
    const receiver = receiverName(t, n);
    if (receiver >= 0) return receiver;
    const caller = callerType(t, n);
    return caller >= 0 ? child(t, caller, "name") : -1;
};

const cardName: RuleTable["cardName"] = (t, u) => {
    const n = u.node;
    switch (t.type[n]) {
        case "class_declaration":
            return `${classWord(t, n)} ${u.name}`;
        case "object_declaration":
            return `object ${u.name}`;
        case "companion_object":
            return child(t, n, "name") >= 0 ? `companion object ${u.name}` : "companion object";
        case "secondary_constructor": {
            const owner = callerType(t, n);
            return owner >= 0 ? `${textOf(t, child(t, owner, "name"))}()` : "constructor()";
        }
    }
    const owner = ownerName(t, n);
    return owner >= 0 ? `${textOf(t, owner)}.${u.name}()` : `${u.name}()`;
};

const DECLARES: ReadonlySet<string> = new Set(["class_declaration", "object_declaration", "companion_object", "function_declaration", "variable_declaration", "class_parameter", "parameter", "type_parameter", "type_alias", "enum_entry", "catch_block", "setter"]);
/** Parents whose identifier child names nothing a link can reach: labels, a package, an import's path and alias, a type constraint's parameter. */
const SKIPS: ReadonlySet<string> = new Set(["this_expression", "super_expression", "return_expression", "package_header", "qualified_identifier", "import", "type_constraint", "jump_expression", "break_expression", "continue_expression"]);

const role = (t: Flat, n: number): Role => {
    const p = t.parent[n];
    const pt = t.type[p];
    if (SKIPS.has(pt)) return { kind: "skip" };
    if (DECLARES.has(pt)) return { kind: "decl" };
    switch (pt) {
        case "value_argument":
            if (argOf(t, p).name !== null && namedChildren(t, p)[0] === n) return { kind: "skip" };
            break;
        case "navigation_expression": {
            const nav = navOf(t, p);
            if (nav && nav.name === n) return { kind: "member", receiver: nav.receiver, expr: p };
            break;
        }
        case "callable_reference": {
            const ids = namedChildren(t, p);
            if (ids[ids.length - 1] !== n) break;
            return ids.length > 1 ? { kind: "member", receiver: ids[0], expr: p } : { kind: "bare", expr: p };
        }
        case "infix_expression": {
            const ids = namedChildren(t, p);
            if (ids.length === 3 && ids[1] === n) return { kind: "member", receiver: ids[0], expr: p };
            break;
        }
    }
    return { kind: "bare", expr: n };
};

const imports = (t: Flat): RulesImport[] =>
    children(t, 0)
        .filter((c) => t.type[c] === "import")
        .flatMap((c): RulesImport[] => {
            const q = childOfType(t, c, "qualified_identifier");
            const ids = q < 0 ? [] : namedChildren(t, q).filter((i) => t.type[i] === "identifier");
            if (ids.length === 0) return [];
            const star = hasToken(t, c, "*");
            const alias = namedChildren(t, c).find((x) => t.type[x] === "identifier") ?? -1;
            const last = ids[ids.length - 1];
            const spec = ids.slice(0, star ? ids.length : -1).map((i) => textOf(t, i)).join(".");
            return [{ local: star ? "" : textOf(t, alias >= 0 ? alias : last), spec, level: 0, name: star ? "*" : textOf(t, last), node: star ? -1 : last, bind: alias >= 0 ? alias : last, stmt: c }];
        });

export const KOTLIN_RULES: RuleTable = {
    unit,
    cardName,
    scope: () => null,
    binds: () => undefined,
    identifiers: new Set(["identifier"]),
    role,
    isCallee: (t, expr) => callAround(t, expr) >= 0,
    isType: (t, n) => t.type[t.parent[n]] === "user_type",
    imports,
};

export const isImport = (t: Flat, n: number): boolean => t.type[n] === "import";
