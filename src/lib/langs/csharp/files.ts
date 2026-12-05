/** Every cache keyed by a `CFile` or a `CType` is one resolution's: each resolution reads the files anew. */

import { memoize, uniqBy } from "../../../vendor/es-toolkit.ts";
import { scopeAt, scopesOut, type RulesFile, type RulesScope } from "../../engine/rule-table.ts";
import { groupToMap, lookup } from "../../core/maps.ts";
import { dirOf } from "../../core/paths.ts";
import { ancestorOfType, child, childOfType, type Flat, hasToken, namedChildren, nodesWhere, textOf } from "../../engine/syntax.ts";
import type { Unit } from "../../engine/pack.ts";
import { doubtOf } from "./doubt.ts";
import { bare, conditional, dotted, hasModifier, headerIf, holder, modifiers, parameterList, paramsOf, TYPE_DECLARATIONS, TYPE_OR_DELEGATE, typeKindOf, typeParams, type Param, type TypeKind } from "./nodes.ts";

type Access = "public" | "internal" | "protected" | "private" | "protected internal" | "private protected";

export const PROJECT_WIDE: ReadonlySet<Access> = new Set(["public", "internal", "protected internal"]);

export type CType = {
    file: CFile;
    node: number;
    name: string;
    arity: number;
    kind: TypeKind | "delegate";
    value: boolean;
    /** A `ref struct`, or may be one: another part of a partial struct may say `ref`. */
    refStruct: boolean;
    outer: CType | null;
    /** Its namespace, dotted; "" for the global one. */
    ns: string;
    unit: Unit | undefined;
    partial: boolean;
    /** `file class X`: seen in its own file alone. */
    fileLocal: boolean;
    /** Declared inside `#if`: some builds lack it. */
    conditional: boolean;
};

export type CMember = {
    kind: "method" | "ctor" | "property" | "field" | "event" | "type" | "constant" | "other";
    name: string;
    owner: CType;
    node: number;
    unit: Unit | undefined;
    isStatic: boolean;
    override: boolean;
    access: Access;
    /** `void IFoo.Run()`: reached through the interface alone. */
    explicit: boolean;
    conditional: boolean;
    params: Param[];
    arity: number;
    /** The written type's node, a method's result's; -1 for none. */
    type: number;
    nested?: CType;
    /** A record's member made from its parameters, or a primary constructor. */
    implicit?: true;
};

type Program = { folder: (dir: string) => readonly CFile[]; compiled: (path: string) => boolean };

export type CFile = {
    f: RulesFile;
    t: Flat;
    path: string;
    dir: string;
    program: Program;
    types: CType[];
    byNode: Map<number, CType>;
    /** `doubtOf`: then the file declares nothing and draws nothing. */
    doubt: string | null;
    nsAt: (n: number) => string;
};

const NAMESPACE: ReadonlySet<string> = new Set(["namespace_declaration"]);

const declaredAround = (t: Flat, n: number): string[] => {
    const ns = ancestorOfType(t, n, NAMESPACE);
    return ns < 0 ? [] : [...declaredAround(t, ns), dotted(t, child(t, ns, "name")).join(".")];
};

const namespaces = (t: Flat): ((n: number) => string) => {
    const scoped = childOfType(t, 0, "file_scoped_namespace_declaration");
    const scopedName = scoped >= 0 ? dotted(t, child(t, scoped, "name")).join(".") : "";
    return (n) => (scoped >= 0 && t.start[n] >= t.end[scoped] ? [scopedName, ...declaredAround(t, n)] : declaredAround(t, n)).join(".");
};

const outerOf = (cf: CFile, n: number): CType | null => {
    const x = ancestorOfType(cf.t, n, TYPE_OR_DELEGATE);
    return x < 0 ? null : (cf.byNode.get(x) ?? outerOf(cf, x));
};

const declaredType = (cf: CFile, n: number): CType => {
    const t = cf.t;
    const ty = t.type[n];
    const mods = modifiers(t, n);
    return {
        file: cf,
        node: n,
        name: bare(textOf(t, child(t, n, "name"))),
        arity: typeParams(t, n).length,
        kind: typeKindOf(ty) ?? "delegate",
        value: ty === "struct_declaration" || (ty === "record_declaration" && hasToken(t, n, "struct")),
        refStruct: ty === "struct_declaration" && (hasToken(t, n, "ref") || mods.includes("partial")),
        outer: outerOf(cf, n),
        ns: cf.nsAt(n),
        unit: cf.f.unitByNode.get(n),
        partial: mods.includes("partial"),
        fileLocal: mods.includes("file"),
        conditional: conditional(t, n),
    };
};

export const readFiles = (files: readonly RulesFile[], compiled: (path: string) => boolean): ((f: RulesFile) => CFile) => {
    const byDir = groupToMap(files, (f) => dirOf(f.path));
    const program: Program = { folder: (dir) => (byDir.get(dir) ?? []).map((f) => cfileOf(f)), compiled: memoize(compiled) };
    const cfileOf = memoize((f: RulesFile): CFile => {
        const t = f.flat;
        const cf: CFile = { f, t, path: f.path, dir: dirOf(f.path), program, types: [], byNode: new Map(), doubt: doubtOf(t), nsAt: namespaces(t) };
        if (cf.doubt) return cf;
        // In tree order, so a type's outer type is in `byNode` before it: `outerOf` reads it there.
        nodesWhere(t, (x) => TYPE_OR_DELEGATE.has(t.type[x]) && child(t, x, "name") >= 0).forEach((n) => cf.byNode.set(n, declaredType(cf, n)));
        cf.types.push(...cf.byNode.values());
        return cf;
    });
    return cfileOf;
};

export const bodyOf = (T: CType): number => child(T.file.t, T.node, "body");

/** A type's members are in scope in its body, not its header (base list, parameters, attributes). */
export const inBody = (T: CType, n: number): boolean => {
    const b = bodyOf(T);
    const t = T.file.t;
    return b >= 0 && t.start[b] <= t.start[n] && t.end[n] <= t.end[b];
};

/** The scopes around a node, innermost first. */
export const scopesAround = (cf: CFile, n: number): RulesScope[] => scopesOut(scopeAt(cf.f, n));

/** A declaration's access: what it writes, else an interface member's public, else a member's private and a top-level type's internal. */
const accessOf = (t: Flat, decl: number, inInterface: boolean): Access => {
    const m = modifiers(t, decl);
    if (m.includes("private") && m.includes("protected")) return "private protected";
    if (m.includes("protected") && m.includes("internal")) return "protected internal";
    const written = (["public", "internal", "protected", "private"] as const).find((a) => m.includes(a));
    if (written) return written;
    if (inInterface) return "public";
    return t.type[holder(t, decl)] === "declaration_list" && TYPE_DECLARATIONS.has(t.type[holder(t, holder(t, decl))]) ? "private" : "internal";
};

/** A member's name: an indexer's `this[]`; a nameless one's (an operator's, a destructor's) its node type. */
const memberName = (t: Flat, c: number): string => {
    if (t.type[c] === "indexer_declaration") return "this[]";
    const name = child(t, c, "name");
    return name >= 0 ? bare(textOf(t, name)) : `#${t.type[c]}`;
};

const fieldKind = (t: Flat, c: number): CMember["kind"] => {
    if (t.type[c] === "event_field_declaration") return "event";
    return hasModifier(t, c, "const") ? "constant" : "field";
};

type Reader = { t: Flat; member: (node: number, name: string, kind: CMember["kind"]) => CMember; declared: (list: number) => CMember[] };
type MemberRule = (r: Reader, c: number) => CMember[];

const heldMembers: MemberRule = (r, c) => r.declared(c);

const fieldMembers: MemberRule = ({ t, member }, c) => {
    const decl = childOfType(t, c, "variable_declaration");
    const type = child(t, decl, "type");
    return namedChildren(t, decl)
        .filter((v) => t.type[v] === "variable_declarator")
        .map((v) => ({ ...member(c, bare(textOf(t, child(t, v, "name"))), fieldKind(t, c)), type }));
};

const signed =
    (kind: CMember["kind"]): MemberRule =>
    ({ t, member }, c) => [{ ...member(c, memberName(t, c), kind), params: paramsOf(t, parameterList(t, c)), arity: typeParams(t, c).length, type: child(t, c, t.type[c] === "method_declaration" ? "returns" : "type") }];

const MEMBER_RULES = lookup<MemberRule>({
    preproc_if: heldMembers,
    preproc_elif: heldMembers,
    preproc_else: heldMembers,
    field_declaration: fieldMembers,
    event_field_declaration: fieldMembers,
    enum_member_declaration: ({ t, member }, c) => [{ ...member(c, bare(textOf(t, child(t, c, "name"))), "constant"), isStatic: true, access: "public" }],
    method_declaration: signed("method"),
    constructor_declaration: signed("ctor"),
    property_declaration: signed("property"),
    indexer_declaration: signed("other"),
    event_declaration: signed("event"),
    operator_declaration: signed("other"),
    conversion_operator_declaration: signed("other"),
    destructor_declaration: signed("other"),
});

export const membersOf = memoize(
    (T: CType): Map<string, CMember[]> => {
        const t = T.file.t;
        const iface = T.kind === "interface";
        const member = (node: number, name: string, kind: CMember["kind"]): CMember => ({
            kind,
            name,
            owner: T,
            node,
            unit: T.file.f.unitByNode.get(node),
            isStatic: hasModifier(t, node, "static") || hasModifier(t, node, "const"),
            override: hasModifier(t, node, "override"),
            access: accessOf(t, node, iface),
            explicit: childOfType(t, node, "explicit_interface_specifier") >= 0,
            conditional: conditional(t, node),
            params: [],
            arity: 0,
            type: -1,
        });
        const reader: Reader = {
            t,
            member,
            declared: (list) =>
                namedChildren(t, list).flatMap((c): CMember[] => {
                    const nested = T.file.byNode.get(c);
                    if (nested) return [{ ...member(c, nested.name, "type"), nested, arity: nested.arity }];
                    return MEMBER_RULES(t.type[c])?.(reader, c) ?? [];
                }),
        };
        const body = reader.declared(bodyOf(T));
        // A primary constructor, and a record's properties made from its parameters.
        const list = childOfType(t, T.node, "parameter_list");
        const ps = list < 0 ? [] : paramsOf(t, list);
        const made = (name: string, kind: CMember["kind"]): CMember => ({ ...member(T.node, name, kind), access: "public", isStatic: false, override: false, explicit: false, implicit: true });
        const ctor: CMember[] = list < 0 ? [] : [{ ...made(T.name, "ctor"), params: ps, unit: T.unit }];
        const taken = new Set([...body, ...ctor].map((m) => m.name));
        const properties = T.kind === "record" ? uniqBy(ps, (p) => p.name).filter((p) => !taken.has(p.name)).map((p): CMember => ({ ...made(p.name, "property"), unit: undefined, type: p.type })) : [];
        return groupToMap([...body, ...ctor, ...properties], (m) => m.name);
    },
    { cache: new WeakMap() }
);

/** Whether a type's declaration may not hold all its members: a part of a partial type, one inside `#if`, or one whose header holds an `#if` (some builds write another base). */
export const openOf = memoize((T: CType): boolean => T.partial || T.conditional || headerIf(T.file.t, T.node), { cache: new WeakMap() });
