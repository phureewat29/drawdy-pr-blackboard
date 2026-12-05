/**
 * JLS 6.4 and 6.5.5. An on-demand import proves nothing: its package's type loses to one of the file's own package the
 * reads may not see (another module's half of a split package, a second class in a file named for another). A package
 * the JDK has is the JDK's whatever a root holds.
 */

import { firstResult } from "../../core/lists.ts";
import type { RulesBinding, RulesScope } from "../../engine/rule-table.ts";
import { perObject } from "../../core/memo.ts";
import { inDir } from "../../core/paths.ts";
import { child } from "../../engine/syntax.ts";
import { isAnonymous, isIface, keyOfRef, memberTypesOf, openOf, pkgOf, type JFile, type JType } from "./files.ts";
import { headerGap } from "./gaps.ts";
import { inheritedLookup, type Hit } from "./inherited.ts";
import { INTERFACE_OBJECT, JAVA_LANG, jdkPackage, jdkType, libNamed, OBJECT, type Lib } from "./library.ts";
import { accessOf, namesOf, supertypeNodes, typeParts, type Access } from "./nodes.ts";
import { packageFile, rootsSeen, typeFile } from "./roots.ts";
import { inBody, isTypeParam, scopesUp, typesSeen } from "./scopes.ts";

/** `none`'s `fqn`: an import's, outside the repository. */
export type TypeRes = { k: "type"; t: JType } | { k: "lib"; lib: Lib } | { k: "param" } | { k: "unknown" } | { k: "none"; fqn?: string };
const UNKNOWN: TypeRes = { k: "unknown" };
export const NONE: TypeRes = { k: "none" };

export const ownerOf = (r: TypeRes): JType | Lib | null => {
    if (r.k === "type") return r.t;
    return r.k === "lib" ? r.lib : null;
};

/** Absent: a 404, or a file that doesn't declare it; unknown: never asked, or too long to read. */
const topAt = (from: JFile, path: string, pkg: string, name: string): JType | "absent" | "unknown" => {
    if (from.program.exists(path) === false) return "absent";
    const jf = from.program.fileAt(path);
    if (!jf) return "unknown";
    return jf.pkg === pkg ? (jf.top.get(name) ?? "absent") : "absent";
};

/** In the roots a file sees, its own first; absent when they all lack it (another module's, a library's, or none). */
const typeIn = (from: JFile, pkg: string, name: string, rel: string): JType | "absent" | "unknown" => {
    if (from.root === null) return "unknown";
    return (
        firstResult(rootsSeen(from.root), (r) => {
            const got = topAt(from, inDir(r, rel), pkg, name);
            return got === "absent" ? undefined : got;
        }) ?? "absent"
    );
};

/** `a.b.Outer.Inner`: an import's names its declared member types alone; none, with its name, when no root the file sees holds it. */
export const fqnType = (from: JFile, segs: readonly string[], imported = false): TypeRes => {
    const tf = typeFile(segs);
    if (!tf) return NONE;
    const l = libNamed(segs.join("."));
    if (jdkPackage(tf.pkg)) return l ? { k: "lib", lib: l } : { k: "none", fqn: segs.join(".") };
    const got = typeIn(from, tf.pkg, tf.top, tf.rel);
    // A JDK type known is the JDK's where no root it sees is known to hold a file of its name: the reads never look for `javax.net.ssl.SSLEngine` in the repository.
    if (l && (got === "absent" || (got === "unknown" && from.root !== null && rootsSeen(from.root).every((r) => from.program.exists(inDir(r, tf.rel)) !== true)))) return { k: "lib", lib: l };
    if (got === "unknown") return UNKNOWN;
    if (got === "absent") return { k: "none", fqn: segs.join(".") };
    return nestedIn({ k: "type", t: got }, tf.nested, imported);
};

const nestedIn = (res: TypeRes, names: readonly string[], imported: boolean): TypeRes => {
    if (names.length === 0) return res;
    if (res.k !== "type") return UNKNOWN;
    const [name, ...rest] = names;
    if (imported) {
        const own = memberTypesOf(res.t).get(name);
        return own ? nestedIn({ k: "type", t: own }, rest, true) : NONE;
    }
    const m = memberType(res.t, name);
    if (m.found === undefined) return m.complete ? NONE : UNKNOWN;
    return nestedIn(m.found, rest, false);
};

/** A member type's lookup: the type, unknown where one not known may hold it, or undefined to look further out. */
const foundOrOn = (m: MemberHit): TypeRes | undefined => {
    if (m.found !== undefined) return m.found;
    return m.complete ? undefined : UNKNOWN;
};

const inClass = (jf: JFile, n: number, s: RulesScope, name: string, bs: readonly RulesBinding[]): TypeRes | undefined => {
    if (bs.some((b) => isTypeParam(jf, b))) return { k: "param" };
    const T = jf.byNode.get(s.node);
    if (!T) return UNKNOWN;
    return inBody(T, n) ? foundOrOn(memberType(T, name)) : undefined;
};

const inBlock = (jf: JFile, bs: readonly RulesBinding[]): TypeRes | undefined => {
    const b = bs.at(-1);
    if (!b) return undefined;
    if (isTypeParam(jf, b)) return { k: "param" };
    const local = jf.byNode.get(jf.t.parent[b.node]);
    return local ? { k: "type", t: local } : UNKNOWN;
};

export const typeName = (jf: JFile, n: number, name: string): TypeRes => {
    const at = jf.t.start[n];
    return (
        firstResult(scopesUp(jf, n), (s) => {
            if (s.kind === "module") return topType(jf, name);
            const bs = typesSeen(jf, s, name, at);
            return s.kind === "class" ? inClass(jf, n, s, name, bs) : inBlock(jf, bs);
        }) ?? topType(jf, name)
    );
};

/**
 * A type the file declares, a single-type import, a single static import's member type, a type of its package in a
 * root it sees, then java.lang's once each such root is known to hold none of the name. A name in lower case, `java` of
 * `java.util.List`, is a package's.
 */
const topType = (jf: JFile, name: string): TypeRes => {
    const own = jf.top.get(name);
    if (own) return { k: "type", t: own };
    const single = jf.singles.find((i) => i.local === name);
    if (single) return fqnType(jf, [...namesOf(single.spec), name], true);
    const viaStatic = firstResult(
        jf.statics.filter((i) => i.local === name),
        (i) => {
            const c = ownerOf(fqnType(jf, namesOf(i.spec), true));
            return c ? foundOrOn(memberType(c, name)) : UNKNOWN;
        }
    );
    if (viaStatic) return viaStatic;
    if (!/^[A-Z]/.test(name)) return NONE;
    if (jf.root === null) return UNKNOWN;
    const got = typeIn(jf, jf.pkg, name, packageFile(jf.pkg, name));
    if (got !== "absent") return got === "unknown" ? UNKNOWN : { k: "type", t: got };
    if (!JAVA_LANG.has(name)) return UNKNOWN;
    const l = libNamed(`java.lang.${name}`);
    return l ? { k: "lib", lib: l } : { k: "none", fqn: `java.lang.${name}` };
};

export const resolveParts = (jf: JFile, n: number, parts: readonly string[]): TypeRes => {
    if (parts.length === 0) return NONE;
    const first = typeName(jf, n, parts[0]);
    if (parts.length === 1) return first;
    // A first name that is no type is a package's: `a.b.Foo`.
    if (first.k === "none" && !first.fqn) return fqnType(jf, parts);
    return membersAlong(first, parts.slice(1));
};

const membersAlong = (res: TypeRes, names: readonly string[]): TypeRes => {
    if (names.length === 0) return res;
    if (res.k !== "type" && res.k !== "lib") return res.k === "none" ? UNKNOWN : res;
    const m = memberType(res.k === "type" ? res.t : res.lib, names[0]);
    if (m.found === undefined) return m.complete ? NONE : UNKNOWN;
    return membersAlong(m.found, names.slice(1));
};

/** Null for a primitive, an array, a type parameter, a type not read. */
export const typeOfNode = (jf: JFile, n: number): JType | null => {
    const r = resolveParts(jf, n, typeParts(jf.t, n));
    return r.k === "type" ? r.t : null;
};

export const inherits = (x: JType | Lib, m: { access: Access; owner: JType | Lib }): boolean => m.access !== "private" && !(m.access === "package" && pkgOf(m.owner) !== pkgOf(x));

type Supers = (JType | Lib | null)[];

const libSupers = (x: Lib): Supers => {
    if (x.supers.length > 0) return x.supers.map((s) => libNamed(s) ?? null);
    if (x === OBJECT() || x === INTERFACE_OBJECT()) return [];
    return [x.iface ? INTERFACE_OBJECT() : OBJECT()];
};

const typeSupers = (x: JType): Supers => {
    const t = x.file.t;
    const written = supertypeNodes(t, x.node).map((n) => ownerOf(resolveParts(x.file, n, typeParts(t, n))));
    // A header that didn't parse as written may name other supertypes.
    if (!isAnonymous(x) && headerGap(t, x.node)) return [null];
    switch (x.kind) {
        case "class":
            return child(t, x.node, "superclass") >= 0 ? written : [OBJECT(), ...written];
        case "interface":
            return written.length > 0 ? written : [INTERFACE_OBJECT()];
        case "enum":
            return [jdkType("java.lang.Enum"), ...written];
        case "record":
            return [jdkType("java.lang.Record"), ...written];
        case "annotation":
            return [jdkType("java.lang.annotation.Annotation")];
        case "constant":
            return [x.outer];
        case "anonymous":
            // It extends a class, or Object and an interface.
            if (written[0] && isIface(written[0])) return [OBJECT(), written[0]];
            return written.length > 0 ? written : [null];
    }
};

/** Read where the declaration is written, where its own members aren't in scope; null for one not known, as a cycle reads. */
export const supersOf: (x: JType | Lib) => Supers = perObject([null], (x: JType | Lib) => (x.k === "lib" ? libSupers(x) : typeSupers(x)));

type MemberHit = Hit<TypeRes>;

const libMemberType = (x: Lib, name: string): MemberHit | undefined => {
    if (!x.types.has(name)) return x.members ? undefined : { complete: false };
    const nested = libNamed(`${x.fqn}.${name}`);
    return { found: nested ? { k: "lib", lib: nested } : UNKNOWN, complete: true };
};

const ownMemberType = (x: JType | Lib, name: string): MemberHit | undefined => {
    if (x.k === "lib") return libMemberType(x, name);
    const own = memberTypesOf(x).get(name);
    if (own) return { found: { k: "type", t: own }, complete: true };
    return openOf(x) ? { complete: false } : undefined;
};

export const memberType = inheritedLookup<TypeRes>(supersOf, {
    own: ownMemberType,
    isInherited: (x, found) => found.k !== "type" || !found.t.outer || inherits(x, { access: accessOf(found.t.file.t, found.t.node, isIface(found.t.outer)), owner: found.t.outer }),
    same: (a, b) => a.k === "type" && b.k === "type" && a.t === b.t,
    ambiguous: UNKNOWN,
});

/** Null for none (an interface, Object) or one not known. */
export const superclassOf = (x: JType | Lib): JType | Lib | null => supersOf(x).find((s) => s === null || !isIface(s)) ?? null;

/** Every supertype's key, the type's own among them, and whether every one is known. */
const closures = new WeakMap<JType | Lib, { keys: Set<string>; complete: boolean }>();
export const closureOf = (x: JType | Lib): { keys: Set<string>; complete: boolean } => {
    const cached = closures.get(x);
    if (cached) return cached;
    const hit = { keys: new Set([keyOfRef(x)]), complete: true };
    closures.set(x, hit);
    // Each supertype joins as it is read, so a cycle back to this type meets what is gathered so far.
    supersOf(x).forEach((s) => {
        const c = s ? closureOf(s) : { keys: [], complete: false };
        c.keys.forEach((k) => hit.keys.add(k));
        hit.complete &&= c.complete;
    });
    return hit;
};
