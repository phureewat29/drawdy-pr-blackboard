import { LIB_NAMES, LIB_STARS } from "./library.ts";
import type { KClass, KDecl, KFile } from "./model.ts";
import { importsOf, isClass, starsOf } from "./outline.ts";
import { unseen } from "./roots.ts";
import type { Tables } from "./tables.ts";

type StarRead = { decls: KDecl[]; lib: boolean };

export const createFileScope = ({ doubtWords, usable, top, byFqn }: Tables) => {
    /** Whether an untrusted file of a package may declare a name. */
    const doubted = (pkg: string, name: string): boolean => doubtWords.get(pkg)?.has(name) ?? false;

    const repoPkgs = new Set(usable.map((f) => f.o.pkg));
    /** Whether a file of a package is read, trusted or not. */
    const pkgRead = (pkg: string): boolean => repoPkgs.has(pkg) || doubtWords.has(pkg);

    const topNamed = (pkg: string, name: string): readonly KDecl[] => top.get(`${pkg}\n${name}`) ?? [];
    const topSeen = (f: KFile, pkg: string, name: string): KDecl[] => topNamed(pkg, name).filter((k) => !unseen(f.path, k.f.path));

    const classesNamed = (from: KFile, fqn: string): KClass[] => (byFqn.get(fqn) ?? []).filter((c) => !unseen(from.path, c.f.path));
    /** A top-level class, or a nested one through its outer classes. */
    const importedClasses = (from: KFile, path: readonly string[]): KClass[] => classesNamed(from, path.join("."));

    /** What one star import brings of a name; null when the package may hold it unseen: nothing read or known declares the package, a known library has the name, a JDK package (any capitalized name). */
    const starRead = (f: KFile, pkg: string, name: string): StarRead | null => {
        if (pkgRead(pkg)) return doubted(pkg, name) ? null : { decls: topSeen(f, pkg, name), lib: false };
        if (LIB_STARS.has(pkg)) return LIB_NAMES.has(name) ? null : { decls: [], lib: true };
        if (/^javax?\./.test(pkg)) return /^[A-Z]/.test(name) ? null : { decls: [], lib: true };
        // `import a.B.*`: a class read's nested classes.
        const cls = classesNamed(f, pkg);
        if (cls.length !== 1) return null;
        const [c] = cls;
        return { decls: (c.d.members.get(name) ?? []).filter((d) => isClass(d) && !d.hidden).map((d) => ({ f: c.f, d })), lib: false };
    };

    /** What a file's star imports bring of a name (those an alias import hides aside), and whether a known library's package is among them; null when one may hold it unseen. */
    const starInfo = (f: KFile, name: string): StarRead | null => {
        const reads = starsOf(f.o, name).map((i) => starRead(f, i.path.join("."), name));
        const known = reads.filter((r): r is StarRead => r !== null);
        if (known.length < reads.length) return null;
        return { decls: known.flatMap((r) => r.decls), lib: known.some((r) => r.lib) };
    };

    /** A class and the top-level functions and properties an import's path names; null when its package isn't read or something there is unknown. */
    const importTargets = (f: KFile, path: readonly string[]): KDecl[] | null => {
        const name = path[path.length - 1];
        const pkg = path.slice(0, -1).join(".");
        if (doubted(pkg, name) || doubted(path.slice(0, -2).join("."), path[path.length - 2] ?? "")) return null;
        // A member of an object (or a companion), or an enum's entry: `import a.B.c`.
        const outer = importedClasses(f, path.slice(0, -1));
        if (outer.length > 1) return null;
        const out: KDecl[] = [
            ...importedClasses(f, path).map((c) => ({ f: c.f, d: c.d })),
            ...topSeen(f, pkg, name).filter((k) => !isClass(k.d)),
            ...outer.flatMap((c) => (c.d.members.get(name) ?? []).filter((d) => !isClass(d)).map((d) => ({ f: c.f, d }))),
        ];
        return out.length > 0 ? out : null;
    };

    /** Null when one import's target isn't read. */
    const importedDecls = (f: KFile, name: string): KDecl[] | null => {
        const targets = importsOf(f.o, name).map((i) => importTargets(f, i.path));
        return targets.some((t) => t === null) ? null : targets.flatMap((t) => t ?? []);
    };

    const noFileDeclaration = (f: KFile, name: string): boolean => !doubted(f.o.pkg, name) && importsOf(f.o, name).length === 0 && starInfo(f, name)?.decls.length === 0 && topSeen(f, f.o.pkg, name).length === 0;

    /** A package's declarations are known when a file of it is read (one not read is out of reach), a known library's (no accessor has a contract), or Java's (none is a property). */
    const pkgKnown = (pkg: string): boolean => pkgRead(pkg) || LIB_STARS.has(pkg) || /^(javax?|android)(\.|$)/.test(pkg);

    return { doubted, pkgRead, pkgKnown, topNamed, topSeen, classesNamed, importedClasses, starInfo, importTargets, importedDecls, noFileDeclaration };
};
