/**
 * What a C# type name means where it is written (C# spec 7.6), and a type's supertypes. A simple type name is a type
 * parameter, a type nested in a type around it (declared or inherited), else a type of the innermost namespace around
 * it, declared in its own file or in a file read beside it (the same folder holds one project's code). Anything
 * further out (an enclosing namespace, a using directive, a global using, another project) may lose to a type the
 * reads never saw, so names nothing sure.
 */

import type { RulesScope } from "../../engine/rule-table.ts";
import { firstResult } from "../../core/lists.ts";
import { lookup } from "../../core/maps.ts";
import { perObject } from "../../core/memo.ts";
import { child, childOfType, namedChildren, textOf } from "../../engine/syntax.ts";
import { inBody, membersOf, openOf, scopesAround, type CFile, type CType } from "./files.ts";
import { arityOf, bare, dotted } from "./nodes.ts";

/** A library type known by its members' names: object, ValueType, Enum, a delegate's base. */
export type Lib = { lib: string; names: ReadonlySet<string> | null; base: Lib | null };

const OBJECT_NAMES = ["Equals", "GetHashCode", "GetType", "ToString", "MemberwiseClone", "ReferenceEquals", "Finalize"];
export const OBJECT: Lib & { names: ReadonlySet<string> } = { lib: "System.Object", names: new Set(OBJECT_NAMES), base: null };
const VALUE_TYPE: Lib = { lib: "System.ValueType", names: OBJECT.names, base: OBJECT };
const ENUM: Lib = {
    lib: "System.Enum",
    names: new Set([...OBJECT_NAMES, "CompareTo", "Format", "GetName", "GetNames", "GetNamesAsUnderlyingType", "GetTypeCode", "GetUnderlyingType", "GetValues", "GetValuesAsUnderlyingType", "HasFlag", "IsDefined", "Parse", "ToObject", "TryFormat", "TryParse"]),
    base: VALUE_TYPE,
};
/** A delegate's base: members not listed, so any of its names is unknown. */
const DELEGATE: Lib = { lib: "System.MulticastDelegate", names: null, base: OBJECT };

export type TypeRes = { k: "type"; t: CType } | { k: "lib"; lib: Lib } | { k: "param" } | { k: "unknown" };
const UNKNOWN: TypeRes = { k: "unknown" };
const PARAM: TypeRes = { k: "param" };

/**
 * How far up its supertypes a walk goes; past it, the walk gives its unsure answer. An assumption, not measured:
 * deeper than real hierarchies go, and it ends the walk in an inheritance cycle (CS0146), which never compiles.
 */
export const CHAIN_CAP = 20;

/** What a name means in a type's scope: a type nested in it, in its body; nothing sure in its header where one may be; null to look further out. */
const inType = (T: CType, n: number, name: string, arity: number): TypeRes | null => {
    if (inBody(T, n)) return nestedType(T, name, arity);
    return (membersOf(T).get(name) ?? []).some((m) => m.kind === "type") || openOf(T) ? UNKNOWN : null;
};

/** What a simple type name means in one scope around a node: null to look further out, "namespace" to look in the namespace around it. */
const inScope = (cf: CFile, n: number, s: RulesScope, name: string, arity: number): TypeRes | "namespace" | null => {
    if (arity === 0 && (s.names.get(name) ?? []).some((b) => b.kind === "type")) return PARAM;
    if (s.kind === "module") return "namespace";
    if (s.kind !== "class") return null;
    const T = cf.byNode.get(s.node);
    return T ? inType(T, n, name, arity) : UNKNOWN;
};

export const typeName = (cf: CFile, n: number, name: string, arity: number): TypeRes => {
    const found = firstResult(scopesAround(cf, n), (s) => inScope(cf, n, s, name, arity));
    return found === undefined || found === "namespace" ? namespaceType(cf, n, name, arity) : found;
};

const namespaceType = (cf: CFile, n: number, name: string, arity: number): TypeRes => {
    const ns = cf.nsAt(n);
    const folder = cf.program.folder(cf.dir);
    const matches = (T: CType): boolean => !T.outer && T.ns === ns && T.name === name && T.arity === arity;
    const beside = folder.flatMap((g) => g.types.filter((T) => matches(T) && (!T.fileLocal || g === cf)));
    if (beside.some((T) => T.file !== cf && !cf.program.compiled(T.file.path))) return UNKNOWN;
    const found = folder.includes(cf) ? beside : [...beside, ...cf.types.filter(matches)];
    return found.length === 1 && !found[0].partial && !found[0].conditional ? { k: "type", t: found[0] } : UNKNOWN;
};

/**
 * A type nested in a type, declared or inherited (a supertype's private one aside); null when no supertype may hold
 * one. One a part of a partial type declares is the type's: no other part may declare the name again.
 */
const nestedType = (T: CType, name: string, arity: number, depth = 0): TypeRes | null => {
    if (depth > CHAIN_CAP) return UNKNOWN;
    const own = (membersOf(T).get(name) ?? []).filter((m) => m.kind === "type" && m.arity === arity && (depth === 0 || m.access !== "private"));
    if (own.length > 0) return own.length === 1 && !own[0].conditional && own[0].nested && !openOf(own[0].nested) ? { k: "type", t: own[0].nested } : UNKNOWN;
    if (openOf(T)) return UNKNOWN;
    const s = supersOf(T);
    const supers = [s.base, ...(T.kind === "interface" ? s.ifaces : [])].filter((x) => x !== undefined);
    if (supers.some((x) => x === null || ("lib" in x && x.names === null))) return UNKNOWN;
    const [first, ...rest] = supers.flatMap((x) => (x === null || "lib" in x ? [] : [nestedType(x, name, arity, depth + 1)])).filter((m) => m !== null);
    if (!first) return null;
    return rest.every((m) => m.k === "type" && first.k === "type" && m.t === first.t) ? first : UNKNOWN;
};

/** A type's base class and interfaces as its declaration writes them; null for one not known. An interface has no base (undefined). */
type Supers = { base: CType | Lib | null | undefined; ifaces: (CType | null)[] };

export const asType = (r: TypeRes): CType | null => (r.k === "type" ? r.t : null);

const readSupers = (T: CType): Supers => {
    if (T.kind === "enum") return { base: ENUM, ifaces: [] };
    if (T.kind === "delegate") return { base: DELEGATE, ifaces: [] };
    const t = T.file.t;
    const entries = namedChildren(t, childOfType(t, T.node, "base_list")).filter((c) => t.type[c] !== "argument_list");
    const resolved = entries.map((e) => typeAt(T.file, t.type[e] === "primary_constructor_base_type" ? child(t, e, "type") : e));
    if (T.kind === "interface") return { base: undefined, ifaces: resolved.map(asType) };
    if (T.kind === "struct" || T.value) return { base: VALUE_TYPE, ifaces: resolved.map(asType) };
    const [first, ...rest] = resolved;
    if (!first) return { base: OBJECT, ifaces: [] };
    if (first.k === "lib") return { base: first.lib, ifaces: rest.map(asType) };
    const ft = asType(first);
    if (ft?.kind === "interface") return { base: OBJECT, ifaces: resolved.map(asType) };
    if (ft && (ft.kind === "class" || ft.kind === "record") && !ft.value) return { base: ft, ifaces: rest.map(asType) };
    return { base: null, ifaces: rest.map(asType) };
};

/** A type's supertypes, read once; in a cycle, not known. */
export const supersOf = perObject<CType, Supers>({ base: null, ifaces: [] }, readSupers);

type TypeRule = (cf: CFile, n: number) => TypeRes;

const unknownType: TypeRule = () => UNKNOWN;

const TYPE_AT = lookup<TypeRule>({
    identifier: (cf, n) => typeName(cf, n, bare(textOf(cf.t, n)), 0),
    generic_name: (cf, n) => typeName(cf, n, dotted(cf.t, n)[0], arityOf(cf.t, n)),
    predefined_type: (cf, n) => (textOf(cf.t, n) === "object" ? { k: "lib", lib: OBJECT } : UNKNOWN),
    qualified_name: (cf, n) => {
        const q = typeAt(cf, child(cf.t, n, "qualifier"));
        const name = child(cf.t, n, "name");
        if (q.k !== "type") return UNKNOWN;
        return nestedType(q.t, dotted(cf.t, name)[0], arityOf(cf.t, name)) ?? UNKNOWN;
    },
});

export const typeAt = (cf: CFile, n: number): TypeRes => (n < 0 ? UNKNOWN : (TYPE_AT(cf.t.type[n]) ?? unknownType)(cf, n));

/** Whether a type is, or provably derives from or implements, another: through declarations that hold in every build. */
export const derives = (a: CType, b: CType, depth = 0): boolean => {
    if (a === b) return true;
    if (depth > CHAIN_CAP || openOf(a)) return false;
    const s = supersOf(a);
    return [s.base, ...s.ifaces].some((x) => !!x && !("lib" in x) && derives(x, b, depth + 1));
};

/** Whether a type's every supertype is known (an interface's too): then no conversion but what they write exists. */
export const knownChain = (T: CType, depth = 0): boolean => {
    if (depth > CHAIN_CAP || openOf(T)) return false;
    const s = supersOf(T);
    return [s.base, ...s.ifaces].every((x) => x === undefined || (x !== null && ("lib" in x ? x.names !== null : knownChain(x, depth + 1))));
};
