import { ancestorOfType } from "../../engine/syntax.ts";
import type { CycleScope } from "../../core/memo.ts";
import type { Files } from "./files.ts";
import type { Hierarchy } from "./hierarchy.ts";
import { LIB_MEMBERS } from "./library.ts";
import type { At, KClass, KFile, Ty } from "./model.ts";
import { CLASS_LIKE, nameOf, nullable, placeIn, stripType, typeParts } from "./nodes.ts";
import { importsOf, isClass, starsOf, type ClassDecl, type Decl } from "./outline.ts";
import { localClassifier, localNames, typeParamsAround } from "./scopes.ts";
import { STD_CLASSES } from "./stdlib.ts";
import type { Visibility } from "./visibility.ts";

export const createClassifiers = (fx: Files, { staticChain }: Hierarchy, { access, usableBy }: Visibility, { perKey }: CycleScope) => {
    /** A hidden class (`@Deprecated(level = HIDDEN)`) is none: no name sees it. */
    const classesAmong = (ds: readonly Decl[], test: (d: ClassDecl) => boolean = () => true): KClass[] =>
        ds.flatMap((d) => {
            const c = isClass(d) && !d.hidden && test(d) ? fx.classOf(d) : undefined;
            return c ? [c] : [];
        });

    const visibleAt = (at: At | null, xs: KClass[]): KClass[] | null => (at ? usableBy(at, xs) : xs);

    /** The classifiers named `name` a class declares inside it; null when one's visibility isn't known or a type alias has the name. */
    const nestedNamed = (c: KClass, name: string, at: At | null): KClass[] | null =>
        c.d.members.get(name)?.some((d) => d.kind === "alias") ? null : visibleAt(at, classesAmong(c.d.members.get(name) ?? []));

    /** Those its superclasses declare (Kotlin's static scope), their private ones aside; null when a supertype isn't known. */
    const inheritedNested = (c: KClass, name: string, at: At | null): KClass[] | null => {
        const supers = staticChain(c)?.slice(1);
        if (!supers || supers.some((x) => x.d.members.get(name)?.some((d) => d.kind === "alias"))) return null;
        return visibleAt(at, supers.flatMap((x) => classesAmong(x.d.members.get(name) ?? [], (d) => !d.mods.has("private"))));
    };

    /**
     * The classifiers named so a class's code sees in its static scope, in Kotlin's order: the class's own nested
     * ones, its companion's, then its superclasses' (not their companions'); null when one isn't known.
     */
    const staticNested = (c: KClass, name: string, at: At | null): KClass[] | null => {
        const own = nestedNamed(c, name, at);
        if (own === null || own.length > 0) return own;
        if (!c.d.companion) return inheritedNested(c, name, at);
        const cc = fx.classOf(c.d.companion);
        const inComp = cc ? nestedNamed(cc, name, at) : null;
        return inComp === null || inComp.length > 0 ? inComp : inheritedNested(c, name, at);
    };

    /**
     * The class a simple type name at a node names, as Kotlin looks one up: type parameters, local classes, each
     * enclosing class's own and inherited nested classes, then the file's level. Null when none is proven: a name of
     * the default imports, a class not read, two.
     */
    const lookupClassifier = (f: KFile, n: number, name: string): KClass | null => {
        if (typeParamsAround(f.t, n).has(name) || localClassifier(f.t, n, name)) return null;
        const around = (below: number): KClass | null => {
            const x = ancestorOfType(f.t, below, CLASS_LIKE);
            if (x < 0) return fileClassifier(f, name);
            // A class's supertypes, annotations and type parameters don't see what it nests.
            if (placeIn(f.t, x, n) === "header") return around(x);
            const c = fx.classAt(f, x);
            // An object literal or an enum entry's body: its supertypes' nested classes are in scope, unknown here.
            if (!c) return f.t.type[x] === "object_literal" || f.t.type[x] === "enum_entry" ? null : around(x);
            const found = staticNested(c, name, { f, n, viaThis: true });
            if (!found || found.length > 1) return null;
            return found.length === 1 ? found[0] : around(x);
        };
        return around(n);
    };

    /** Explicit imports, then the package, then star imports. */
    const fileClassifier = (f: KFile, name: string): KClass | null => {
        const top: At = { f, n: 0, viaThis: false };
        const one = (found: KClass[]) => (found.length === 1 && access(top, found[0]) === "yes" ? found[0] : null);
        const explicit = importsOf(f.o, name);
        if (explicit.length > 1) return null;
        if (explicit.length === 1) return fx.doubted(explicit[0].path.slice(0, -1).join("."), explicit[0].path[explicit[0].path.length - 1]) ? null : one(fx.importedClasses(f, explicit[0].path));
        if (fx.doubted(f.o.pkg, name)) return null;
        const pkg = usableBy(top, fx.classesNamed(f, f.o.pkg ? `${f.o.pkg}.${name}` : name).filter((c) => !c.d.owner));
        if (pkg === null) return null;
        if (pkg.length > 0) return pkg.length === 1 ? pkg[0] : null;
        // A type alias of the package by that name: no class.
        if (fx.topSeen(f, f.o.pkg, name).some((k) => k.d.kind === "alias")) return null;
        const stars = starsOf(f.o, name);
        if (stars.some((s) => fx.doubted(s.path.join("."), name))) return null;
        return one(stars.flatMap((s) => fx.importedClasses(f, [...s.path, name])));
    };

    const typeMade = perKey(null, (f: KFile, typeNode: number): Ty | null => {
        const now = resolveTypeNow(f, typeNode);
        if (now?.k !== "class") return now;
        const pc = fx.platformClass(f, now.c);
        return pc ? { ...now, c: pc } : null;
    });
    const resolveType = (f: KFile, typeNode: number): Ty | null => (typeNode < 0 ? null : typeMade(f, typeNode));
    const resolveTypeNow = (f: KFile, typeNode: number): Ty | null => {
        const t = f.t;
        const isNull = nullable(t, typeNode);
        const x = stripType(t, typeNode);
        if (x < 0 || t.type[x] !== "user_type") return null;
        const parts = typeParts(t, x);
        if (parts.length === 0) return null;
        if (parts.length > 1) {
            const c = qualifiedClass(f, parts.map((p) => p.name));
            return c ? { k: "class", c, nullable: isNull } : null;
        }
        const n = parts[0].name;
        const first = nameOf(t, n);
        if (typeParamsAround(t, x).has(first)) return { k: "param", nullable: isNull };
        const c = lookupClassifier(f, n, first);
        if (c) return { k: "class", c, nullable: isNull };
        // A library type an import names, whose members are known.
        const imp = importsOf(f.o, first);
        if (imp.length === 1 && LIB_MEMBERS.has(imp[0].path.join(".")) && fx.importedClasses(f, imp[0].path).length === 0 && !enclosingNested(f, n, first) && !typeParamsAround(t, n).has(first)) return { k: "lib", name: imp[0].path.join("."), nullable: isNull };
        // A name of the default imports that nothing read declares.
        return STD_CLASSES.has(first) && !shadowedStd(f, n, first) ? { k: "std", name: first, nullable: isNull } : null;
    };

    const shadowedStd = (f: KFile, n: number, name: string): boolean =>
        typeParamsAround(f.t, n).has(name) || localClassifier(f.t, n, name) || importsOf(f.o, name).length > 0 || fx.starInfo(f, name)?.decls.length !== 0 || fx.topNamed(f.o.pkg, name).length > 0 || enclosingNested(f, n, name);

    const enclosingNested = (f: KFile, n: number, name: string): boolean => {
        const around = (below: number): boolean => {
            const x = ancestorOfType(f.t, below, CLASS_LIKE);
            if (x < 0) return false;
            if (placeIn(f.t, x, n) === "header") return around(x);
            const c = fx.classAt(f, x);
            if (!c) return true;
            const found = staticNested(c, name, null);
            return !found || found.length > 0 || around(x);
        };
        return around(n);
    };

    const outerClass = (f: KFile, names: readonly number[], first: string): { c: KClass; next: number } | null => {
        const c = lookupClassifier(f, names[0], first);
        if (c) return { c, next: 1 };
        // A package path, then a top-level class of that package; a name that may be a class or a value starts no package path.
        if (/^[A-Z]/.test(first) || importsOf(f.o, first).length > 0 || localNames(f.t, names[0]).has(first)) return null;
        const segs = names.map((x) => nameOf(f.t, x));
        const hits = segs.map((_, k) => fx.classesNamed(f, segs.slice(0, k + 1).join(".")).filter((x) => !x.d.owner && x.f.o.pkg === segs.slice(0, k).join(".")));
        const k = hits.findIndex((h) => h.length === 1);
        return k < 0 ? null : { c: hits[k][0], next: k + 1 };
    };

    const qualifiedClass = (f: KFile, names: readonly number[]): KClass | null => {
        const first = nameOf(f.t, names[0]);
        if (typeParamsAround(f.t, names[0]).has(first)) return null;
        const outer = outerClass(f, names, first);
        if (!outer) return null;
        return names.slice(outer.next).reduce<KClass | null>((c, x) => {
            const nested = c && nestedNamed(c, nameOf(f.t, x), { f, n: x, viaThis: false });
            return nested && nested.length === 1 ? nested[0] : null;
        }, outer.c);
    };

    const valueType = (f: KFile, typeNode: number): Ty | null => {
        const r = resolveType(f, typeNode);
        return r && r.k !== "param" ? r : null;
    };

    return { nestedNamed, staticNested, lookupClassifier, resolveType, valueType, shadowedStd, qualifiedClass };
};
