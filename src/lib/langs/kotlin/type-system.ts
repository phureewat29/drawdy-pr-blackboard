import type { CycleScope } from "../../core/memo.ts";
import { namedChildren, textOf } from "../../engine/syntax.ts";
import { createClassifiers } from "./classifiers.ts";
import type { Files } from "./files.ts";
import { createHierarchy } from "./hierarchy.ts";
import type { KClass, KDecl, Verdict } from "./model.ts";
import { hasTypeArgs, nullable, stripType, TYPE_NODES, typeParts } from "./nodes.ts";
import { createVisibility } from "./visibility.ts";

export type TypeSystem = ReturnType<typeof createTypeSystem>;

export const createTypeSystem = (fx: Files, memos: CycleScope) => {
    const hierarchy = createHierarchy(fx, (f, typeNode) => resolveType(f, typeNode), memos);
    const visibility = createVisibility(fx, hierarchy);
    const classifiers = createClassifiers(fx, hierarchy, visibility, memos);
    const { ancestry, libTypes, isSubclass, implicitSupers } = hierarchy;
    const { resolveType } = classifiers;

    const extensionFit = (k: KDecl, recv: KClass): Verdict => {
        const r = resolveType(k.f, k.d.receiver);
        if (!r || r.k === "param" || !ancestry(recv)) return "maybe";
        if (r.k === "std" && r.name === "Any") return "sure";
        // A library type takes a class with library supertypes, or one it is implicitly: an enum is an Enum, Comparable and Serializable, an annotation class an Annotation.
        if (r.k === "lib" || r.k === "std") return libTypes(recv) || implicitSupers(recv).has(r.name) ? "maybe" : "no";
        const sub = isSubclass(recv, r.c);
        if (sub === null) return "maybe";
        if (!sub) return "no";
        // `fun Box<Foo>.ext()` takes a `Box<Bar>` or not: the receiver's type arguments aren't known.
        return hasTypeArgs(k.f.t, k.d.receiver) ? "maybe" : "sure";
    };

    const argKey = (k: KDecl, a: number): string => {
        const t = k.f.t;
        const ty = namedChildren(t, a).find((c) => TYPE_NODES.has(t.type[c])) ?? -1;
        if (ty < 0) return textOf(t, a).trim() === "*" ? "*" : "?unknown";
        const variance = namedChildren(t, a).filter((c) => t.type[c] === "variance_modifier").map((c) => textOf(t, c)).join("");
        return `${variance}${typeKeyOf(k, ty)}`;
    };

    /** A type as a key: a class's id or a default-import type's name, with its type arguments' keys; a function type's written text; "?unknown" when not known. */
    const typeKeyOf = (k: KDecl, node: number): string => {
        if (node < 0) return "?unknown";
        const t = k.f.t;
        const x = stripType(t, node);
        const q = nullable(t, node) ? "?" : "";
        // A function type's names resolve in its own file: the same text in another file may name other types.
        if (x >= 0 && t.type[x] === "function_type") return `fn:${k.f.path}:${textOf(t, x).replace(/\s+/g, "")}${q}`;
        const r = resolveType(k.f, node);
        if (!r || r.k === "param") return "?unknown";
        const args = x >= 0 && t.type[x] === "user_type" ? typeParts(t, x).flatMap((part) => (part.args >= 0 ? namedChildren(t, part.args) : [])) : [];
        const argKeys = args.map((a) => argKey(k, a));
        return (r.k === "class" ? `class:${r.c.fqn}` : `${r.k}:${r.name}`) + (argKeys.length ? `<${argKeys.join(",")}>` : "") + q;
    };

    const { staticChain, libNames, markersOf } = hierarchy;
    const { access, split, usableBy } = visibility;
    const { lookupClassifier, nestedNamed, staticNested, shadowedStd, qualifiedClass, valueType } = classifiers;
    return { resolveType, valueType, lookupClassifier, nestedNamed, staticNested, staticChain, shadowedStd, qualifiedClass, ancestry, libNames, libTypes, isSubclass, markersOf, access, split, usableBy, extensionFit, typeKeyOf };
};
