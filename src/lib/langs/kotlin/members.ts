import { textOf } from "../../engine/syntax.ts";
import type { At, KClass, KDecl, Level } from "./model.ts";
import { nullable, stripType } from "./nodes.ts";
import { isClass } from "./outline.ts";
import type { TypeSystem } from "./type-system.ts";

/** A level that may hold anything: the lookup stops there. */
export const UNKNOWN: Level = { cands: [], unknown: true };

const ANY_MEMBERS: ReadonlySet<string> = new Set(["equals", "hashCode", "toString"]);
const ENUM_MEMBERS: ReadonlySet<string> = new Set(["name", "ordinal", "compareTo", "values", "valueOf", "entries", "declaringJavaClass", "getDeclaringClass", "describeConstable", "finalize", "clone"]);
const DATA_MEMBER = /^(copy|component\d+)$/;

const paramKey = (k: KDecl, type: number): string => textOf(k.f.t, stripType(k.f.t, type)).replace(/\s+/g, "");

const sameSignature = (a: KDecl, b: KDecl): boolean => {
    if (a.d.kind !== b.d.kind) return false;
    if (a.d.kind !== "fun") return true;
    if (a.d.params.length !== b.d.params.length || a.d.typeParams.length !== b.d.typeParams.length || (a.d.receiver >= 0) !== (b.d.receiver >= 0)) return false;
    return a.d.params.every((p, i) => paramKey(a, p.type) === paramKey(b, b.d.params[i].type) && nullable(a.f.t, p.type) === nullable(b.f.t, b.d.params[i].type));
};

/** An interface, an object or an abstract class has no constructor a call can name. */
export const ctorCands = (c: KClass): KDecl[] | null => {
    const d = c.d;
    if (d.kind === "object" || d.kind === "companion" || d.kind === "annotation") return null;
    if (d.kind === "interface") return d.mods.has("fun") ? null : [];
    if (d.kind === "enum" || d.mods.has("abstract") || d.mods.has("sealed")) return [];
    if (d.mods.has("inner")) return null;
    return d.ctors.filter((x) => !x.hidden).map((x) => ({ f: c.f, d: x }));
};

/** Members a class has without declaring them: an enum's, a data class's, a `@Serializable` class's companion's `serializer()` (kotlinx.serialization's plugin). */
const implicitMember = (c: KClass, name: string): boolean =>
    (c.d.kind === "enum" && ENUM_MEMBERS.has(name)) ||
    (c.d.mods.has("data") && DATA_MEMBER.test(name)) ||
    (name === "serializer" && (c.d.annotations.includes("Serializable") || (c.d.kind === "companion" && c.d.owner?.annotations.includes("Serializable") === true)));

export type Members = ReturnType<typeof createMembers>;

export const createMembers = (types: TypeSystem) => {
    /** A class's members of a name, its own and its supertypes' not private; null when a supertype isn't known or one has implicit members of the name. */
    const membersFound = (c: KClass, name: string): { ancestry: KClass[]; members: KDecl[] } | null => {
        if (ANY_MEMBERS.has(name)) return null;
        const a = types.ancestry(c);
        if (!a || types.libNames(c).has(name) || a.some((x) => implicitMember(x, name))) return null;
        const members = a.flatMap((x) => (x.d.members.get(name) ?? []).filter((d) => !((x !== c && d.mods.has("private")) || d.hidden)).map((d) => ({ f: x.f, d })));
        return { ancestry: a, members };
    };
    const membersNamed = (c: KClass, name: string): KDecl[] | null => membersFound(c, name)?.members ?? null;

    /** A member a subclass declares `override` with the same parameters and type parameters stands for the one it overrides; overloads of one class all stay. */
    const derivedOnly = (a: readonly KClass[], ms: KDecl[]): KDecl[] => {
        const rank = (k: KDecl) => a.findIndex((x) => x.f === k.f && x.d === k.d.owner);
        const sorted = [...ms].sort((x, y) => rank(x) - rank(y));
        return sorted.filter((m) => !sorted.some((o) => rank(o) < rank(m) && o.d.mods.has("override") && sameSignature(o, m)));
    };

    /** An enum's `name` and a library supertype's count; null when the members aren't known. */
    const propMember = (c: KClass, name: string): boolean | null => {
        if (types.libNames(c).has(name) || (ENUM_MEMBERS.has(name) && (types.ancestry(c) ?? [c]).some((a) => a.d.kind === "enum"))) return true;
        const m = membersNamed(c, name);
        return m === null ? null : m.some((k) => k.d.kind === "prop");
    };

    const propertyOf = (c: KClass, name: string, at: At): KDecl | null => {
        const found = membersFound(c, name);
        const ms = found ? types.usableBy(at, found.members) : null;
        if (!found || !ms) return null;
        const props = derivedOnly(found.ancestry, ms.filter((m) => m.d.kind === "prop"));
        if (props.length !== 1 || ms.some((m) => m.d.kind !== "prop" && m.d.kind !== "fun")) return null;
        return props[0];
    };

    const memberLevel = (c: KClass, name: string, at: At): Level => {
        const found = membersFound(c, name);
        if (found === null) return UNKNOWN;
        const { ok, hidden } = types.split(at, found.members);
        const both = [...ok, ...hidden];
        // A member extension (`fun D.ext()` in the class) needs a second receiver: unknown here.
        if (both.some((m) => m.d.kind === "fun" && m.d.receiver >= 0)) return UNKNOWN;
        // A nested class of the name, its own, a superclass's or an inner one: its constructor competes. An interface's nested class isn't seen past it.
        const chain = types.staticChain(c) ?? [];
        if (both.some((m) => isClass(m.d) && (m.d.mods.has("inner") || chain.some((x) => x.d === m.d.owner)))) return UNKNOWN;
        // A property of the name may be invoked when no function applies; one whose visibility is unknown, too.
        return { cands: derivedOnly(found.ancestry, ok.filter((m) => m.d.kind === "fun")), hidden: hidden.filter((m) => m.d.kind === "fun"), weak: both.some((m) => m.d.kind === "prop") };
    };

    return { membersNamed, propMember, propertyOf, memberLevel };
};
