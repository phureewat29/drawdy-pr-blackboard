// Node types and fields are tree-sitter-java 0.23.5's.

import { lookup } from "../../core/maps.ts";
import { child, hasToken, namedChildren, textOf, type Flat } from "../../engine/syntax.ts";

export type Access = "public" | "protected" | "package" | "private";

export type TypeKind = "class" | "interface" | "enum" | "record" | "annotation";

export const TYPE_KINDS: ReadonlyMap<string, TypeKind> = new Map([
    ["class_declaration", "class"],
    ["interface_declaration", "interface"],
    ["enum_declaration", "enum"],
    ["record_declaration", "record"],
    ["annotation_type_declaration", "annotation"],
]);
export const TYPE_DECLARATIONS: ReadonlySet<string> = new Set(TYPE_KINDS.keys());
export const TYPE_BODIES: ReadonlySet<string> = new Set(["class_body", "interface_body", "annotation_type_body", "enum_body_declarations"]);
export const CONSTRUCTORS: ReadonlySet<string> = new Set(["constructor_declaration", "compact_constructor_declaration"]);

/** -1 for an anonymous class's body or an enum constant's. */
const ownerOfBody = (t: Flat, body: number): number => {
    const up = t.parent[body];
    const p = t.type[body] === "enum_body_declarations" && up >= 0 ? t.parent[up] : up;
    return p >= 0 && TYPE_DECLARATIONS.has(t.type[p]) ? p : -1;
};

/** A top-level type or a member of one, at any depth: what a card can stand for. */
export const isMember = (t: Flat, n: number): boolean => {
    const p = t.parent[n];
    if (p < 0) return false;
    if (t.type[p] === "program") return true;
    if (!TYPE_BODIES.has(t.type[p])) return false;
    const owner = ownerOfBody(t, p);
    return owner >= 0 && isMember(t, owner);
};

export const isAnonymousBody = (t: Flat, n: number): boolean => t.type[n] === "class_body" && (t.type[t.parent[n]] === "object_creation_expression" || t.type[t.parent[n]] === "enum_constant");

export const isAnnotation = (t: Flat, n: number): boolean => t.type[n] === "annotation" || t.type[n] === "marker_annotation";

export const isVar = (t: Flat, type: number): boolean => type >= 0 && t.type[type] === "type_identifier" && textOf(t, type) === "var";

/** `Foo` of `Foo... xs`. */
export const spreadType = (t: Flat, n: number): number => namedChildren(t, n).find((c) => t.type[c] !== "modifiers" && t.type[c] !== "variable_declarator" && !isAnnotation(t, c)) ?? -1;

const PRIMITIVE_TYPES: ReadonlySet<string> = new Set(["integral_type", "floating_point_type", "boolean_type"]);

export const isPrimitiveType = (t: Flat, n: number): boolean => PRIMITIVE_TYPES.has(t.type[n]);

/** A record's components too; never the receiver parameter. */
export const parametersOf = (t: Flat, decl: number): number[] => namedChildren(t, child(t, decl, "parameters")).filter((c) => t.type[c] === "formal_parameter" || t.type[c] === "spread_parameter");

export const dimsOf = (t: Flat, dims: number): number => (dims < 0 ? 0 : (textOf(t, dims).match(/\[/g) ?? []).length);

export const namesOf = (spec: string): string[] => (spec ? spec.split(".") : []);

export const dotted = (t: Flat, n: number): string[] => {
    if (n < 0) return [];
    return t.type[n] === "scoped_identifier" ? [...dotted(t, child(t, n, "scope")), textOf(t, child(t, n, "name"))] : [textOf(t, n)];
};

/** `a.b.Foo<T>` gives [a, b, Foo]; a primitive, an array or `var` gives []. */
export const typeParts = (t: Flat, n: number): string[] => (n < 0 ? [] : (TYPE_PARTS(t.type[n])?.(t, n) ?? []));

const TYPE_PARTS = lookup<(t: Flat, n: number) => string[]>({
    type_identifier: (t, n) => (isVar(t, n) ? [] : [textOf(t, n)]),
    generic_type: (t, n) => typeParts(t, namedChildren(t, n)[0] ?? -1),
    annotated_type: (t, n) => typeParts(t, namedChildren(t, n).find((c) => !isAnnotation(t, c)) ?? -1),
    scoped_type_identifier: (t, n) => {
        const parts = namedChildren(t, n).filter((c) => !isAnnotation(t, c));
        const head = typeParts(t, parts[0] ?? -1);
        return parts.length > 1 && head.length > 0 ? [...head, textOf(t, parts[parts.length - 1])] : [];
    },
});

/** `extends` and `implements` as written, or an anonymous class's base. */
export const supertypeNodes = (t: Flat, n: number): number[] => {
    if (t.type[n] === "class_body") {
        const creation = t.parent[n];
        return t.type[creation] === "object_creation_expression" && child(t, creation, "type") >= 0 ? [child(t, creation, "type")] : [];
    }
    const sup = child(t, n, "superclass");
    const lists = [child(t, n, "interfaces"), namedChildren(t, n).find((c) => t.type[c] === "extends_interfaces") ?? -1].filter((l) => l >= 0);
    const implemented = lists.flatMap((l) => namedChildren(t, l).filter((tl) => t.type[tl] === "type_list").flatMap((tl) => namedChildren(t, tl)));
    return [...(sup >= 0 ? namedChildren(t, sup) : []), ...implemented];
};

export const hasModifier = (t: Flat, decl: number, word: string): boolean => {
    const mods = namedChildren(t, decl).find((c) => t.type[c] === "modifiers") ?? -1;
    return mods >= 0 && hasToken(t, mods, word);
};

export const accessOf = (t: Flat, decl: number, inInterface: boolean): Access => {
    if (hasModifier(t, decl, "private")) return "private";
    if (hasModifier(t, decl, "protected")) return "protected";
    return inInterface || hasModifier(t, decl, "public") ? "public" : "package";
};

/** The body of `new T(…) { … }`, an anonymous class that extends T rather than calls it. */
export const anonymousBody = (t: Flat, creation: number): number | undefined => namedChildren(t, creation).find((c) => t.type[c] === "class_body");

/** `outer.new Inner()`: the type is a member of outer's class, never a name in scope. */
export const qualifiedCreation = (t: Flat, creation: number): boolean => namedChildren(t, creation).some((c) => t.field[c] === "" && t.type[c] !== "class_body" && !isAnnotation(t, c));

const upTo = (t: Flat, n: number, type: string): number => {
    const p = t.parent[n];
    return p >= 0 && t.type[p] === type ? p : n;
};

/** The creation whose class a type name is: `new Foo()`, `new a.b.Foo()`, `new Foo<>()`; -1 for none. */
export const creationOf = (t: Flat, n: number): number => {
    const scoped = t.parent[n];
    if (scoped >= 0 && t.type[scoped] === "scoped_type_identifier" && namedChildren(t, scoped).at(-1) !== n) return -1;
    const written = upTo(t, upTo(t, n, "scoped_type_identifier"), "generic_type");
    const creation = t.parent[written];
    return creation >= 0 && t.type[creation] === "object_creation_expression" && t.field[written] === "type" ? creation : -1;
};

export const isType = (t: Flat, n: number): boolean => t.type[n] === "type_identifier" || t.type[t.parent[n]] === "marker_annotation" || t.type[t.parent[n]] === "annotation" || t.type[t.parent[n]] === "record_pattern";

export const mayBeType = (t: Flat, n: number): boolean => {
    if (t.type[n] === "type_identifier") return true;
    const p = t.parent[n];
    const pt = t.type[p];
    if ((pt === "marker_annotation" || pt === "annotation") && t.field[n] === "name") return true;
    if (pt === "record_pattern" || ((pt === "method_invocation" || pt === "field_access") && t.field[n] === "object")) return true;
    return pt === "method_reference" && namedChildren(t, p)[0] === n;
};

export const argCount = (t: Flat, call: number): number => namedChildren(t, child(t, call, "arguments")).length;

