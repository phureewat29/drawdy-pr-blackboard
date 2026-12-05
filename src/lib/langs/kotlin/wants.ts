import type { RulesFile } from "../../engine/rule-table.ts";
import type { ModuleContext } from "../../engine/pack.ts";
import { dirOf, inDir } from "../../core/paths.ts";
import { firstPart } from "../../core/text.ts";
import { ancestorOfType, nodesWhere, type Flat } from "../../engine/syntax.ts";
import { nameOf, stripType, typeParts } from "./nodes.ts";
import { importsOf, outlineOf, type Outline } from "./outline.ts";
import { gradleRootOf, type Root } from "./roots.ts";
import { STD_CLASSES } from "./stdlib.ts";
import { uniq } from "../../../vendor/es-toolkit.ts";

/** Packages no repository file holds: the JDK's, the standard library's, Android's. */
const LIBRARY = /^(java|javax|kotlin|kotlinx|android|androidx|dalvik|sun|jdk|org\.(junit|jetbrains\.annotations))(\.|$)/;

const ANNOTATION: ReadonlySet<string> = new Set(["annotation"]);

/** The folder a file's package folders start in, when its path ends with them. */
const baseOf = (path: string, pkg: string): string | null => {
    const dir = dirOf(path);
    if (!pkg) return dir;
    const tail = pkg.replace(/\./g, "/");
    if (dir === tail) return "";
    return dir.endsWith(`/${tail}`) ? dir.slice(0, -tail.length - 1) : null;
};

/** The roots a source set's code also sees: its module's common one, main for a test. */
const commonRoots = (r: Root): string[] => {
    const flat = !r.dir.includes("/src/") || /\/(src|test)$/.test(r.dir);
    const inModule = (rel: string) => inDir(r.module, rel);
    if (flat && /\/(common|jvm|posix|desktop|js|nix|darwin)\/(src|test)$/.test(r.dir)) return [inModule("common/src"), ...(r.dir.endsWith("/test") ? [r.dir.replace(/\/test$/, "/src")] : [])];
    return [
        ...(/Test$/.test(r.set) ? [inModule(`src/${r.set.replace(/Test$/, "Main")}/kotlin`)] : []),
        ...(r.set === "test" ? [inModule("src/main/kotlin"), inModule("src/main/java")] : []),
        ...(r.set !== "main" && r.set !== "test" ? [inModule("src/commonMain/kotlin")] : []),
    ];
};

const ownRoots = (path: string, pkg: string): string[] => {
    const base = baseOf(path, pkg);
    const own = base !== null ? [base] : [];
    const r = gradleRootOf(path);
    return r ? uniq([...own, ...commonRoots(r)]) : own;
};

/** A capitalized name an identifier writes in a type, a call or a qualifier; null in an annotation, for a constant's (`MAX_SIZE`), or another. */
const writtenName = (t: Flat, n: number): string | null => {
    const name = nameOf(t, n);
    if (!/^[A-Z]/.test(name) || /^[A-Z0-9_]+$/.test(name)) return null;
    const p = t.type[t.parent[n]];
    if (p === "import" || p === "qualified_identifier" || p === "package_header") return null;
    if (p === "user_type" && typeParts(t, t.parent[n])[0]?.name !== n) return null;
    // A name after `.` is a member or a nested class of what's before it.
    if (p === "navigation_expression" && t.first[t.parent[n]] !== n) return null;
    return ancestorOfType(t, n, ANNOTATION) < 0 ? name : null;
};

const namesWritten = (t: Flat): Set<string> => new Set(nodesWhere(t, (n) => t.type[n] === "identifier").flatMap((n) => writtenName(t, n) ?? []));

/**
 * The paths to read for Kotlin's names. A class lives, by Kotlin's convention, in `<Name>.kt` under its package's
 * folders: looked for in the file's own source root, then its module's common root, then the roots of its module's
 * other files read. For a changed file, the capitalized names it writes and doesn't declare; for every file read, its
 * classes' supertypes, round after round. A package that shares no prefix with a package read is a library's: nothing
 * is guessed in it.
 */
export const kotlinWants = (files: readonly RulesFile[], ctx: ModuleContext, changed: (path: string) => boolean): string[] => {
    const known = new Set<string>(ctx.known);
    const outlines = new Map<RulesFile, Outline>(files.map((f) => [f, outlineOf(f.flat)]));
    const read = [...outlines.values()];
    const declaredTop = new Set(read.flatMap((o) => o.classes.filter((c) => !c.owner).map((c) => `${o.pkg}\n${c.name}`)));
    const allRoots = uniq([...outlines].map(([f, o]) => baseOf(f.path, o.pkg)).filter((b) => b !== null));
    // The packages read and their prefixes: a package sharing none of its first two segments with them is a library's.
    const repoPkgs = new Set(
        read.flatMap((o) => {
            const segs = o.pkg.split(".");
            return segs.map((_, i) => segs.slice(0, i + 1).join("."));
        })
    );
    const repoPkg = (pkg: string) => repoPkgs.has(pkg.split(".").slice(0, 2).join(".")) || repoPkgs.has(firstPart(pkg));
    const moduleOf = (root: string) => gradleRootOf(`${root}/x/X.kt`)?.module ?? gradleRootOf(`${root}/`)?.module ?? null;
    /** Paths in order, past those known missing: two a round, none past `tries` misses (the next roots come once a path is known missing). */
    const toAsk = (paths: readonly string[], tries: number, asked = 0, missed = 0): string[] => {
        if (paths.length === 0) return [];
        const [p, ...rest] = paths;
        if (ctx.exists(p) === false) return missed + 1 >= tries ? [] : toAsk(rest, tries, asked, missed + 1);
        return asked + 1 >= 2 ? [p] : [p, ...toAsk(rest, tries, asked + 1, missed)];
    };
    /** A class by name, in packages in order (the file's own, then its star imports'); none once a file of it is read. */
    const want = (from: RulesFile, o: Outline, pkgs: readonly string[], name: string, tries: number): string[] => {
        if (!/^[A-Z]/.test(name)) return [];
        const live = pkgs.filter((pkg) => !LIBRARY.test(pkg) && repoPkg(pkg));
        if (live.some((pkg) => declaredTop.has(`${pkg}\n${name}`))) return [];
        const own = ownRoots(from.path, o.pkg);
        // The file's own roots in every package, then the other roots read of its module.
        const mod = gradleRootOf(from.path)?.module;
        const others = allRoots.filter((r) => !own.includes(r) && mod !== undefined && moduleOf(r) === mod);
        const paths = [own, others].flatMap((roots) => live.flatMap((pkg) => roots.map((r) => inDir(r, inDir(pkg.replace(/\./g, "/"), `${name}.kt`)))));
        return paths.some((p) => known.has(p)) ? [] : toAsk(paths, tries);
    };
    /** Through the file's import, else its package; a supertype's also through its star imports. */
    const wantName = (f: RulesFile, o: Outline, name: string, declared: Set<string>, supertype: boolean): string[] => {
        if (declared.has(name)) return [];
        const imp = importsOf(o, name)[0];
        if (imp) {
            // `import a.b.Outer.Inner`: Outer's file.
            const cls = imp.path.findIndex((s) => /^[A-Z]/.test(s));
            return cls >= 0 ? want(f, o, [imp.path.slice(0, cls).join(".")], imp.path[cls], 4) : [];
        }
        if (STD_CLASSES.has(name)) return [];
        return supertype ? want(f, o, [o.pkg, ...o.imports.filter((i) => i.star).map((i) => i.path.join("."))], name, 8) : want(f, o, [o.pkg], name, 3);
    };
    const wanted = [...outlines].flatMap(([f, o]) => {
        const t = f.flat;
        const declared = new Set(o.decls.map((d) => d.name));
        const written = changed(f.path) ? [...namesWritten(t)].flatMap((name) => wantName(f, o, name, declared, false)) : [];
        // Each class's supertypes, wherever the file is.
        const supers = o.classes.flatMap((c) =>
            c.supers.flatMap((s) => {
                const x = stripType(t, s.type);
                const first = x >= 0 && t.type[x] === "user_type" ? typeParts(t, x)[0] : undefined;
                return first ? wantName(f, o, nameOf(t, first.name), declared, true) : [];
            })
        );
        return [...written, ...supers];
    });
    return uniq(wanted);
};
