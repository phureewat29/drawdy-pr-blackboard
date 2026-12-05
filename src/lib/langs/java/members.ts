// JLS 8.2, 8.4.8 and 9.4.1. A supertype not read, a class with a parse gap, or one Lombok writes into may hold any member: then a set of members is not `complete`.

import { memoize, once, uniq, uniqBy } from "../../../vendor/es-toolkit.ts";
import { groupToMap, lookup } from "../../core/maps.ts";
import { perKey } from "../../core/memo.ts";
import { child, children, namedChildren, textOf, type Flat } from "../../engine/syntax.ts";
import type { Unit } from "../../engine/pack.ts";
import { isIface, memberNodes, openOf, type JType } from "./files.ts";
import { classTypeVar, viewType } from "./generics.ts";
import { inheritedLookup, superHits, type Hit } from "./inherited.ts";
import type { Lib } from "./library.ts";
import { accessOf, CONSTRUCTORS, dimsOf, hasModifier, parametersOf, type Access } from "./nodes.ts";
import { keyOfParams, loneVars, paramTypes, staticType } from "./signatures.ts";
import { libParam, refTo, type SType } from "./static-types.ts";
import { inherits, supersOf, typeOfNode } from "./type-names.ts";

/** Declared, implicit (`values()`, a record's accessor), or a JDK type's. */
export type JMethod = {
    name: string;
    owner: JType | Lib;
    /** -1 for one no declaration writes. */
    node: number;
    unit: Unit | undefined;
    n: number;
    varargs: boolean;
    isStatic: boolean;
    abstract: boolean;
    access: Access;
    /** `org.x.Box,int,java.lang.String`; null where a parameter's type can't be told apart from others. */
    key: () => string | null;
    /** A varargs one as its array. */
    params: () => SType[];
};

/** `typeVar`: the class's type variable its type is, which a subclass's supertype clause may bind. */
export type JField = { owner: JType | Lib; access: Access; isStatic: boolean; type: () => JType | null; static: () => SType; typeVar: () => string | null };

type Members = { methods: Map<string, JMethod[]>; ctors: JMethod[]; fields: Map<string, JField> };

export type MethodSet = { list: JMethod[]; complete: boolean };

export const recordComponents = (T: JType): number[] => parametersOf(T.file.t, T.node);

const declaredMethod = (T: JType, decl: number, components: readonly number[]): JMethod => {
    const t = T.file.t;
    const ty = t.type[decl];
    const ps = parametersOf(t, decl);
    const compact = ty === "compact_constructor_declaration";
    const isStatic = hasModifier(t, decl, "static");
    const iface = isIface(T);
    return {
        name: CONSTRUCTORS.has(ty) ? T.name : textOf(t, child(t, decl, "name")),
        owner: T,
        node: decl,
        unit: T.file.f.unitByNode.get(decl),
        n: compact ? components.length : ps.length,
        varargs: (compact ? components : ps).some((c) => t.type[c] === "spread_parameter"),
        isStatic,
        abstract: ty === "annotation_type_element_declaration" || hasModifier(t, decl, "abstract") || (iface && child(t, decl, "body") < 0 && !isStatic && !hasModifier(t, decl, "default") && !hasModifier(t, decl, "private")),
        access: accessOf(t, decl, iface),
        key: once(() => keyOfParams(T.file, compact ? components : ps)),
        params: once(() => (compact ? paramTypes(T.file, components) : paramTypes(T.file, ps, loneVars(t, decl, ps)))),
    };
};

const declaredField = (T: JType, typeNode: number, dims: number, isStatic: boolean, access: Access): JField => ({
    owner: T,
    access,
    isStatic,
    type: once(() => (typeNode >= 0 && dims === 0 ? typeOfNode(T.file, typeNode) : null)),
    static: once(() => staticType(T.file, typeNode, dims)),
    typeVar: once(() => (dims === 0 && !isStatic ? classTypeVar(T, typeNode) : null)),
});

/** An enum's `values()` or a record's accessor (`at`, its component). */
const implicitMethod = (T: JType, name: string, n: number, isStatic: boolean, key: string, at?: { node: number; unit: Unit | undefined }): JMethod => ({
    name,
    owner: T,
    node: at?.node ?? -1,
    unit: at?.unit,
    n,
    varargs: false,
    isStatic,
    abstract: false,
    access: "public",
    key: () => key,
    params: () => (key ? key.split(",").map(libParam) : []),
});

type Declared = { k: "method" | "ctor"; m: JMethod } | { k: "field"; name: string; field: JField };

const methodOf = (k: "method" | "ctor") => (T: JType, c: number, components: readonly number[]): Declared[] => [{ k, m: declaredMethod(T, c, components) }];

const fieldsOf = (T: JType, c: number): Declared[] => {
    const t = T.file.t;
    const iface = isIface(T);
    return children(t, c).flatMap((d): Declared[] => {
        const name = t.field[d] === "declarator" ? child(t, d, "name") : -1;
        return name >= 0 ? [{ k: "field", name: textOf(t, name), field: declaredField(T, child(t, c, "type"), dimsOf(t, child(t, d, "dimensions")), iface || hasModifier(t, c, "static"), accessOf(t, c, iface)) }] : [];
    });
};

const DECLARES = lookup<(T: JType, c: number, components: readonly number[]) => Declared[]>({
    method_declaration: methodOf("method"),
    annotation_type_element_declaration: methodOf("method"),
    constructor_declaration: methodOf("ctor"),
    compact_constructor_declaration: methodOf("ctor"),
    field_declaration: fieldsOf,
    constant_declaration: fieldsOf,
    enum_constant: (T, c) => [{ k: "field", name: textOf(T.file.t, child(T.file.t, c, "name")), field: { owner: T, access: "public", isStatic: true, type: () => T, static: () => refTo(T), typeVar: () => null } }],
});

/** The implicit members included. */
export const membersOf = memoize(
    (T: JType): Members => {
        const t = T.file.t;
        const components = T.kind === "record" ? recordComponents(T) : [];
        const declared = memberNodes(T).flatMap((c) => DECLARES(t.type[c])?.(T, c, components) ?? []);
        const methods = [
            ...declared.flatMap((d) => (d.k === "method" ? [d.m] : [])),
            ...(T.kind === "enum" ? [implicitMethod(T, "values", 0, true, ""), implicitMethod(T, "valueOf", 1, true, "java.lang.String")] : []),
        ];
        // An accessor the record doesn't declare is implicit: its component's, on the record's card.
        const accessors = uniqBy(components, (c) => textOf(t, componentName(t, c)))
            .filter((c) => !methods.some((m) => m.name === textOf(t, componentName(t, c)) && m.n === 0))
            .map((c) => implicitMethod(T, textOf(t, componentName(t, c)), 0, false, "", { node: c, unit: T.unit }));
        const componentFields = components.map((c): [string, JField] => [textOf(t, componentName(t, c)), declaredField(T, t.type[c] === "formal_parameter" ? child(t, c, "type") : -1, 0, false, "private")]);
        return {
            methods: groupToMap([...methods, ...accessors], (m) => m.name),
            ctors: declared.flatMap((d) => (d.k === "ctor" ? [d.m] : [])),
            fields: new Map([...declared.flatMap((d): [string, JField][] => (d.k === "field" ? [[d.name, d.field]] : [])), ...componentFields]),
        };
    },
    { cache: new WeakMap() }
);

/** A varargs component's name is its declarator's. */
const componentName = (t: Flat, c: number): number => {
    const name = child(t, c, "name");
    return name >= 0 ? name : (namedChildren(t, namedChildren(t, c).find((x) => t.type[x] === "variable_declarator") ?? -1)[0] ?? c);
};

const libMethods = memoize(
    (x: Lib): Map<string, JMethod[]> =>
        groupToMap(
            x.methods.map((m): JMethod => ({ ...m, owner: x, node: -1, unit: undefined, key: () => m.key, params: once(() => m.params.map(libParam)) })),
            (m) => m.name
        ),
    { cache: new WeakMap() }
);

const declaredMethods = (x: JType | Lib, name: string): JMethod[] => (x.k === "lib" ? libMethods(x).get(name) : membersOf(x).methods.get(name)) ?? [];

/**
 * A cycle reads as not known. An interface's static method is no member of what extends it. A declared method hides an
 * inherited one of the same parameter types, and a class's concrete method an interface's.
 */
export const methodsOf: (x: JType | Lib, name: string) => MethodSet = perKey({ list: [], complete: false }, (x: JType | Lib, name: string) => {
    const own = declaredMethods(x, name);
    const closed = x.k === "lib" ? x.members : !openOf(x);
    const supers = superHits(supersOf(x), (s) => methodsOf(s, name));
    const inherited = uniq(supers.hits.flatMap((set) => set.list.filter((m) => inherits(x, m) && !(m.isStatic && isIface(m.owner)))));
    const complete = closed && supers.complete;
    const same = (a: JMethod, b: JMethod) => a.n === b.n && a.varargs === b.varargs && a.key() !== null && a.key() === b.key();
    const all = [...own, ...inherited.filter((m) => !own.some((d) => same(d, m)))];
    return { list: all.filter((m) => !(isIface(m.owner) && all.some((c) => c !== m && !isIface(c.owner) && !c.abstract && same(c, m)))), complete };
});

/** "unknown": a JDK type's, or ambiguous. */
type FieldHit = Hit<JField | "unknown">;

const ownField = (x: JType | Lib, name: string): FieldHit | undefined => {
    if (x.k === "lib" && x.fields.has(name)) return { found: "unknown", complete: true };
    if (x.k === "lib") return x.members ? undefined : { complete: false };
    const own = membersOf(x).fields.get(name);
    if (own) return { found: own, complete: true };
    return openOf(x) ? { complete: false } : undefined;
};

export const fieldOf = inheritedLookup<JField | "unknown">(supersOf, {
    own: ownField,
    isInherited: (x, found) => found === "unknown" || inherits(x, found),
    same: (a, b) => a === b,
    ambiguous: "unknown",
});

/** As a member of S: `free` through `this` or `super` in S's code, else through an expression of S's type. */
export const fieldType = (S: JType | Lib, fd: JField, free: boolean): JType | null => fd.type() ?? viewType(S, fd.owner, fd.typeVar(), free);

export const fieldStatic = (S: JType | Lib, fd: JField, free: boolean): SType => {
    const v = fd.typeVar() ? viewType(S, fd.owner, fd.typeVar(), free) : null;
    return v ? refTo(v) : fd.static();
};
