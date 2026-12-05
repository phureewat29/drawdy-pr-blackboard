import type { Files } from "./files.ts";
import { JAVA_ONLY, LIB_NAMES } from "./library.ts";
import type { Members } from "./members.ts";
import type { Core, KDecl, KFile } from "./model.ts";
import { stripType } from "./nodes.ts";
import { importName, importsOf, isClass, type Import } from "./outline.ts";
import type { Args, Overloads } from "./overloads.ts";
import { STD_CLASSES, STD_TOP } from "./stdlib.ts";
import type { TypeSystem } from "./type-system.ts";

export const createNameSources = (fx: Files, types: TypeSystem, mb: Members, ov: Overloads, core: Pick<Core, "framesAt">) => {
    const { framesAt } = core;
    const { membersNamed } = mb;

    const receiversHold = (f: KFile, n: number, name: string, ok: (ms: KDecl[]) => boolean): boolean =>
        framesAt(f, n).every((fr) => {
            if (fr.ty === "unknown" || fr.ty.k !== "class") return false;
            const ms = membersNamed(fr.ty.c, name);
            return ms !== null && ok(ms);
        });

    /** Whether whatever a receiver around may answer a bare call with before the file's import of the name is known: its members, an extension of the package or of a star import's known package. */
    const receiversFree = (f: KFile, n: number, name: string): boolean =>
        framesKnown(f, n, name) && (framesAt(f, n).length === 0 || f.o.imports.every((i) => !i.star || fx.classesNamed(f, i.path.join(".")).length === 1 || fx.pkgKnown(i.path.join("."))));

    /** A class read's members, or the standard library's or a known library's (none with a contract). */
    const framesKnown = (f: KFile, n: number, name: string): boolean => framesAt(f, n).every((fr) => fr.ty !== "unknown" && (fr.ty.k !== "class" ? fr.ty.k !== "param" : membersNamed(fr.ty.c, name) !== null));

    /** Whether no value of the name a bare call may invoke instead is read: a property not of a function type, or an object. */
    const valuesFree = (f: KFile, n: number, name: string, explicit: Import[]): boolean =>
        seen(f, n, name, explicit).every((k) => k.d.kind === "fun" || (k.d.kind === "prop" ? k.d.type >= 0 && k.f.t.type[stripType(k.f.t, k.d.type)] === "function_type" : isClass(k.d) && k.d.kind !== "object"));

    const seen = (f: KFile, n: number, name: string, explicit: Import[]): KDecl[] => [
        ...framesAt(f, n).flatMap((fr) => (fr.ty !== "unknown" && fr.ty.k === "class" ? (membersNamed(fr.ty.c, name) ?? []) : [])),
        ...explicit.flatMap((i) => fx.importTargets(f, i.path) ?? []),
        ...fx.topSeen(f, f.o.pkg, name),
        ...(fx.starInfo(f, name)?.decls ?? []),
    ];

    const declaredRead = (f: KFile, n: number, name: string, explicit: Import[], args: Args): boolean => seen(f, n, name, explicit).some((k) => k.d.kind === "fun" && ov.verdictOf(f, args, k) !== "no");

    /** Whether everything a bare name may call is read; an unread file of the package is out of reach. */
    const sourcesRead = (f: KFile, n: number, name: string, explicit: Import[]): boolean =>
        receiversHold(f, n, name, () => true) && !explicit.some((i) => fx.importTargets(f, i.path) === null) && !fx.doubted(f.o.pkg, name) && fx.starInfo(f, name) !== null;

    const extRead = (f: KFile, n: number, name: string, explicit: Import[], kind: "fun" | "prop"): boolean => seen(f, n, name, explicit).some((k) => k.d.kind === kind && k.d.receiver >= 0);

    /** Whether a name read alone is declared where the reads see it (a file not trusted may declare it). */
    const declaredAround = (f: KFile, x: number, name: string): boolean =>
        importsOf(f.o, name).length > 0 ||
        fx.doubted(f.o.pkg, name) ||
        fx.topSeen(f, f.o.pkg, name).length > 0 ||
        (fx.starInfo(f, name)?.decls.length ?? 1) > 0 ||
        types.lookupClassifier(f, x, name) !== null ||
        STD_TOP.has(name) ||
        STD_CLASSES.has(name) ||
        LIB_NAMES.has(name);

    /** Whether every import that may bring a property of the name is of a known package, and `free` holds of what it brings: a package's name, or the declarations an import names. */
    const propImportsHold = (f: KFile, name: string, free: { pkg: (pkg: string) => boolean; targets: (ks: KDecl[]) => boolean }): boolean =>
        f.o.imports.every((i) => {
            const path = i.path.join(".");
            if (i.star) return fx.classesNamed(f, path).length === 1 || (fx.pkgKnown(path) && free.pkg(path));
            if (importName(i) !== name || JAVA_ONLY.test(`${path}.`)) return true;
            const targets = fx.importTargets(f, i.path);
            if (targets) return free.targets(targets);
            const pkg = i.path.slice(0, -1).join(".");
            return fx.pkgKnown(pkg) && free.pkg(pkg);
        });

    const isProp = (k: KDecl): boolean => k.d.kind === "prop";
    const ANY = { pkg: () => true, targets: () => true };

    /** A file not trusted counts as known: a contract in it names every function and property it declares. */
    const propsKnown = (f: KFile, name: string): boolean => propImportsHold(f, name, ANY);

    /** That, and none brings one. */
    const noPropsImported = (f: KFile, name: string): boolean =>
        propImportsHold(f, name, { pkg: (pkg) => !fx.doubted(pkg, name) && !fx.topSeen(f, pkg, name).some(isProp), targets: (ks) => !ks.some(isProp) });

    return { receiversHold, receiversFree, framesKnown, valuesFree, declaredRead, sourcesRead, extRead, declaredAround, propsKnown, noPropsImported };
};

export type NameSources = ReturnType<typeof createNameSources>;
