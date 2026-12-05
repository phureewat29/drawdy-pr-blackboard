// A cache keyed by a `JFile` or a `JType` is one resolution's: each resolution reads the files anew.

import type { RulesFile } from "../../engine/rule-table.ts";
import { memoize } from "../../../vendor/es-toolkit.ts";
import { getOrThrow } from "../../core/maps.ts";
import { child, children, closest, eachNode, namedChildren, textOf, type Flat } from "../../engine/syntax.ts";
import type { ModuleContext, Unit } from "../../engine/pack.ts";
import { headerGap } from "./gaps.ts";
import type { Lib } from "./library.ts";
import { isAnonymousBody, isMember, TYPE_DECLARATIONS, TYPE_KINDS, type TypeKind } from "./nodes.ts";
import { outlineOf, type Outline } from "./roots.ts";

/** `exists`: undefined for a path never asked. */
type Program = { exists: (path: string) => boolean | undefined; fileAt: (path: string) => JFile | undefined };

/** A class-like declaration: named (top-level, a member, local) or anonymous (`new T() { … }`, an enum constant's body). */
export type JType = {
    k: "type";
    file: JFile;
    /** The declaration, or an anonymous class's body: the node that opens its scope. */
    node: number;
    name: string;
    kind: TypeKind | "anonymous" | "constant";
    outer: JType | null;
    unit: Unit | undefined;
};

export type JFile = Outline & { f: RulesFile; t: Flat; byNode: Map<number, JType>; top: Map<string, JType>; program: Program };

const classKind = (t: Flat, n: number): JType["kind"] | null => {
    const declared = TYPE_KINDS.get(t.type[n]);
    if (declared) return declared;
    if (!isAnonymousBody(t, n)) return null;
    return t.type[t.parent[n]] === "enum_constant" ? "constant" : "anonymous";
};

export const readFiles = (files: readonly RulesFile[], ctx: ModuleContext): ((f: RulesFile) => JFile) => {
    const byPath = new Map(files.map((f) => [f.path, f]));
    const program: Program = {
        exists: ctx.exists,
        fileAt: (path) => {
            const f = byPath.get(path);
            return f ? jfileOf(f) : undefined;
        },
    };
    const jfileOf = memoize((f: RulesFile): JFile => {
        const t = f.flat;
        const jf: JFile = { ...outlineOf(f), f, t, byNode: new Map(), top: new Map(), program };
        // Its types point back at the file, so they fill its maps once it is made; an outer type comes first in tree order.
        eachNode(t, (n) => {
            const kind = classKind(t, n);
            if (!kind) return;
            const outer = jf.byNode.get(closest(t, t.parent[n], (x) => jf.byNode.has(x))) ?? null;
            const named = kind !== "anonymous" && kind !== "constant";
            const T: JType = { k: "type", file: jf, node: n, name: named ? textOf(t, child(t, n, "name")) : "", kind, outer, unit: named ? f.unitByNode.get(n) : undefined };
            jf.byNode.set(n, T);
            if (named && t.parent[n] === 0) jf.top.set(T.name, T);
        });
        return jf;
    });
    return jfileOf;
};

export const isIface = (x: JType | Lib): boolean => (x.k === "lib" ? x.iface : x.kind === "interface" || x.kind === "annotation");

/** A class written in an expression, with no header. */
export const isAnonymous = (T: JType): boolean => T.kind === "anonymous" || T.kind === "constant";

const nestedName = (T: JType): string[] => (T.outer ? [...nestedName(T.outer), T.name] : [T.name]);

/** The same whichever file names the type: `org.x.Outer.Inner`, or `#path:node` for a local or anonymous class. */
export const typeKey = (T: JType): string => {
    if (!isMember(T.file.t, T.node)) return `#${T.file.f.path}:${T.node}`;
    return [...(T.file.pkg ? [T.file.pkg] : []), ...nestedName(T)].join(".");
};

export const keyOfRef = (x: JType | Lib): string => (x.k === "lib" ? x.fqn : typeKey(x));

export const pkgOf = (x: JType | Lib): string => (x.k === "lib" ? x.fqn.slice(0, x.fqn.lastIndexOf(".")) : x.file.pkg);

export const topOfType = (T: JType): JType => (T.outer ? topOfType(T.outer) : T);

const bodyOf = (T: JType): number => (isAnonymous(T) ? T.node : child(T.file.t, T.node, "body"));

/** An enum's constants and its members alike. */
export const memberNodes = (T: JType): number[] => {
    const t = T.file.t;
    return namedChildren(t, bodyOf(T)).flatMap((c) => (t.type[c] === "enum_body_declarations" ? namedChildren(t, c) : [c]));
};

export const memberTypesOf = memoize(
    (T: JType): Map<string, JType> => {
        const t = T.file.t;
        return new Map(memberNodes(T).filter((c) => TYPE_DECLARATIONS.has(t.type[c])).map((c) => [textOf(t, child(t, c, "name")), getOrThrow(T.file.byNode, c)]));
    },
    { cache: new WeakMap() }
);

/**
 * Whether a class's members may not be as written: Lombok writes some, and a parse gap in its header or a member's
 * may hide one or change its parameters (`Class<?> @Nullable ... types` doesn't parse in tree-sitter-java 0.23.5).
 */
export const openOf = memoize(
    (T: JType): boolean => {
        if (T.file.lombok) return true;
        const t = T.file.t;
        if (!isAnonymous(T) && headerGap(t, T.node)) return true;
        const body = bodyOf(T);
        const members = (body >= 0 ? children(t, body) : []).flatMap((c) => (t.type[c] === "enum_body_declarations" ? namedChildren(t, c) : [c]));
        return members.some((m) => t.type[m] === "ERROR" || t.start[m] === t.end[m] || (t.type[m] !== "block" && t.type[m] !== "static_initializer" && headerGap(t, m)));
    },
    { cache: new WeakMap() }
);
