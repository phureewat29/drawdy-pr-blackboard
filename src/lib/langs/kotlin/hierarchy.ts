import type { CycleScope } from "../../core/memo.ts";
import type { Files } from "./files.ts";
import { uniq } from "../../../vendor/es-toolkit.ts";
import { mapAllOrNull } from "../../core/lists.ts";
import { LIB_MEMBERS } from "./library.ts";
import type { KClass, KFile, Ty } from "./model.ts";
import type { DeclKind, WrittenSuper } from "./outline.ts";

type Super = { k: "class"; c: KClass } | { k: "any" } | { k: "lib"; name: string; members: ReadonlySet<string> } | { k: "unknown" };

/** `classes`: every class a class is, itself first; `members` and `types`: what its library supertypes give. */
type Lineage = { classes: KClass[]; members: ReadonlySet<string>; types: ReadonlySet<string> };

const NONE: ReadonlySet<string> = new Set();
const NO_LINEAGE: Lineage = { classes: [], members: NONE, types: NONE };
const UNKNOWN: Super = { k: "unknown" };

/** The library types a class of a kind is without writing them. */
const IMPLICIT_SUPERS: Readonly<Partial<Record<DeclKind, readonly string[]>>> = {
    enum: ["Enum", "Comparable", "Serializable", "java.io.Serializable", "java.lang.Enum", "java.lang.Comparable"],
    annotation: ["Annotation", "java.lang.annotation.Annotation"],
};

/** `resolveType` may be stored but never called while the hierarchy is built: it comes from the classifiers built on it (`type-system.ts`). */
export const createHierarchy = (fx: Files, resolveType: (f: KFile, typeNode: number) => Ty | null, { perObject }: CycleScope) => {
    const superOf = (c: KClass, s: WrittenSuper): Super => {
        const r = resolveType(c.f, s.type);
        if (s.by) return UNKNOWN;
        if (r?.k === "class") return { k: "class", c: r.c };
        if (r?.k === "std" && r.name === "Any") return { k: "any" };
        if (!r || (r.k !== "std" && r.k !== "lib")) return UNKNOWN;
        const members = LIB_MEMBERS.get(r.name);
        return members ? { k: "lib", name: r.name, members } : UNKNOWN;
    };
    /** A class among its own supertypes has one unknown. */
    const supersOf = perObject([UNKNOWN], (c: KClass): Super[] => c.d.supers.map((s) => superOf(c, s)));

    /** Null when a supertype isn't known. An enum's implicit Enum and an annotation's Annotation aren't here: their members are listed apart. */
    const lineage = perObject(null, (c: KClass): Lineage | null => {
        const ups = mapAllOrNull(supersOf(c), lineageOf);
        if (!ups) return null;
        return { classes: uniq([c, ...ups.flatMap((up) => up.classes)]), members: new Set(ups.flatMap((up) => [...up.members])), types: new Set(ups.flatMap((up) => [...up.types])) };
    });
    const lineageOf = (s: Super): Lineage | null => {
        switch (s.k) {
            case "any":
                return NO_LINEAGE;
            case "unknown":
                return null;
            case "lib":
                return { classes: [], members: s.members, types: new Set([s.name]) };
            case "class":
                return lineage(s.c);
        }
    };

    const ancestry = (c: KClass): KClass[] | null => lineage(c)?.classes ?? null;
    const libNames = (c: KClass): ReadonlySet<string> => lineage(c)?.members ?? NONE;
    /** A library supertype may have no members (`java.io.Serializable`). */
    const libTypes = (c: KClass): boolean => (lineage(c)?.types.size ?? 0) > 0;

    const isSubclass = (c: KClass, of: KClass): boolean | null => {
        const a = ancestry(c);
        if (a) return a.includes(of);
        return c === of ? true : null;
    };

    /** The annotations on a class and its supertypes that may be DSL markers: two implicit receivers marked alike hide the outer one's members from code in the inner one. */
    const markersOf = (c: KClass): Set<string> => new Set((ancestry(c) ?? [c]).flatMap((x) => x.d.annotations.filter((a) => fx.mayMark(a))));

    const superclassOf = (c: KClass): KClass | undefined => supersOf(c).flatMap((s) => (s.k === "class" ? [s.c] : [])).find((x) => x.d.kind === "class");

    /** The classes whose static scope (companion, nested classes) a class's code sees: it, then its superclasses; an interface's only inside it. */
    const staticChain = (c: KClass): KClass[] | null => {
        if (!ancestry(c)) return null;
        const up = (chain: KClass[]): KClass[] => {
            const next = superclassOf(chain[chain.length - 1]);
            return !next || chain.includes(next) ? chain : up([...chain, next]);
        };
        return up([c]);
    };

    const implicitSupers = (c: KClass): Set<string> => new Set((ancestry(c) ?? [c]).flatMap((x) => IMPLICIT_SUPERS[x.d.kind] ?? []));

    return { ancestry, libNames, libTypes, isSubclass, markersOf, staticChain, implicitSupers };
};

export type Hierarchy = ReturnType<typeof createHierarchy>;
