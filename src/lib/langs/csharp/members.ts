/**
 * Member lookup (C# spec 12.5), level by level up a type's base classes, each level the members of the name one type
 * declares that the site may use. A class reaches no interface's members by name. A level not known (a base not read,
 * a partial declaration, a member inside `#if`) ends the walk with the lookup incomplete.
 */

import { uniq } from "../../../vendor/es-toolkit.ts";
import { mapAllOrNull } from "../../core/lists.ts";
import { membersOf, openOf, PROJECT_WIDE, scopesAround, type CFile, type CMember, type CType } from "./files.ts";
import type { Fit } from "./static-types.ts";
import { derives, knownChain, OBJECT, supersOf, type Lib } from "./type-names.ts";

/** One type's members of a name (an interface's base interfaces' together); a library type's (`lib`), whose members aren't read. */
type Level = { owner: CType; members: CMember[] } | { lib: Lib };

export type Lookup = { levels: readonly Level[]; complete: boolean };

const INCOMPLETE: Lookup = { levels: [], complete: false };

/** How code reaches a member: through its own instance (`this`, `base`, a bare name), a type, or another value. */
export type Via = "self" | "type" | "value";

/** The members a record gets without writing them, beside or instead of those it declares of the name: not read. */
const RECORD: Lib & { names: ReadonlySet<string> } = { lib: "record", names: new Set(["Equals", "GetHashCode", "ToString", "PrintMembers", "Deconstruct", "EqualityContract"]), base: null };

/** The types around a node, innermost first. */
export const typesAround = (cf: CFile, n: number): CType[] =>
    scopesAround(cf, n)
        .filter((s) => s.kind === "class")
        .map((s) => cf.byNode.get(s.node))
        .filter((T) => T !== undefined);

export const soleMember = (found: Lookup): CMember | undefined => {
    const first = found.levels[0];
    return first && !("lib" in first) && first.members.length === 1 ? first.members[0] : undefined;
};

/** Whether code at a node may use a member (C# spec 7.5): a protected instance one, from a deriving class, only through that class's own instance; "maybe" where a base not read leaves it open. */
const access = (cf: CFile, n: number, m: CMember, via: Via): Fit => {
    if (PROJECT_WIDE.has(m.access)) return "yes";
    const around = typesAround(cf, n);
    if (around.includes(m.owner)) return "yes";
    if (m.access === "private") return "no";
    if (around.some((S) => derives(S, m.owner))) return m.isStatic || via !== "value" ? "yes" : "maybe";
    return around.every((S) => knownChain(S)) ? "no" : "maybe";
};

/** The members of a name one type declares that a site may use; null when one may be inside `#if` or its access isn't known. */
const usableOf = (T: CType, name: string, cf: CFile, n: number, via: Via): CMember[] | null => {
    const found = (membersOf(T).get(name) ?? []).filter((m) => !m.explicit && m.kind !== "ctor");
    if (found.some((m) => m.conditional)) return null;
    const fit = found.map((m) => access(cf, n, m, via));
    return fit.includes("maybe") ? null : found.filter((_, i) => fit[i] === "yes");
};

/** The most levels a lookup walks; past them it is incomplete. An assumption, not measured, as `CHAIN_CAP` is. */
const LEVELS_CAP = 30;

const after = (levels: readonly Level[], rest: Lookup): Lookup => ({ levels: [...levels, ...rest.levels], complete: rest.complete });

export const memberLookup = (T: CType, name: string, cf: CFile, n: number, via: Via): Lookup => {
    if (T.kind === "interface") return interfaceLookup(T, name, cf, n);
    const from = (X: CType | Lib | null | undefined, depth: number): Lookup => {
        if (depth >= LEVELS_CAP) return INCOMPLETE;
        if (X === null || X === undefined) return { levels: [], complete: X === undefined };
        return "lib" in X ? fromLib(X, depth) : fromType(X, depth);
    };
    const fromLib = (X: Lib, depth: number): Lookup => {
        if (X.names === null) return INCOMPLETE;
        const here: Level[] = X.names.has(name) ? [{ lib: X }] : [];
        return X.base === null ? { levels: here, complete: true } : after(here, from(X.base, depth + 1));
    };
    const fromType = (X: CType, depth: number): Lookup => {
        if (openOf(X)) return INCOMPLETE;
        const usable = usableOf(X, name, cf, n, via);
        if (usable === null) return INCOMPLETE;
        const here: Level[] = [...(X.kind === "record" && RECORD.names.has(name) ? [{ lib: RECORD }] : []), ...(usable.length > 0 ? [{ owner: X, members: usable }] : [])];
        return after(here, from(supersOf(X).base, depth + 1));
    };
    return from(T, 0);
};

const knownBases = (X: CType): CType[] | null => {
    const bases = supersOf(X).ifaces;
    const known = bases.filter((b): b is CType => b !== null && !openOf(b));
    return known.length === bases.length ? known : null;
};

/**
 * An interface's base interfaces, each once, breadth first; null when one isn't known or may not hold all its
 * members. No type's bases are read after the first that fails: the caches they fill would fill in another order.
 */
const baseInterfaces = (T: CType): CType[] | null => {
    const spread = (met: ReadonlySet<CType>, frontier: readonly CType[]): CType[] | null => {
        if (frontier.length === 0) return [...met].slice(1);
        const bases = mapAllOrNull(frontier, knownBases);
        if (bases === null) return null;
        const fresh = uniq(bases.flat().filter((b) => !met.has(b)));
        return spread(new Set([...met, ...fresh]), fresh);
    };
    return spread(new Set([T]), [T]);
};

/** An interface's levels: its own members, then all its base interfaces' (C# spec 12.5: every base interface is searched), then object's. */
const interfaceLookup = (T: CType, name: string, cf: CFile, n: number): Lookup => {
    if (openOf(T)) return INCOMPLETE;
    const own = usableOf(T, name, cf, n, "value");
    if (own === null) return INCOMPLETE;
    const levels: Level[] = own.length > 0 ? [{ owner: T, members: own }] : [];
    const inherited = baseInterfaces(T)?.map((b) => usableOf(b, name, cf, n, "value"));
    if (!inherited || !inherited.every((ms) => ms !== null)) return { levels, complete: false };
    const rest = inherited.flat();
    const restLevel: Level[] = rest.length > 0 ? [{ owner: rest[0].owner, members: rest }] : [];
    const objectLevel: Level[] = OBJECT.names.has(name) ? [{ lib: OBJECT }] : [];
    return { levels: [...levels, ...restLevel, ...objectLevel], complete: true };
};
