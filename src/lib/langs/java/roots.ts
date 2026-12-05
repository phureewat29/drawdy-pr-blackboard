// A file's package clause, against its folders, gives its source root.

import type { RulesFile, RulesImport } from "../../engine/rule-table.ts";
import { memoize } from "../../../vendor/es-toolkit.ts";
import { dirOf } from "../../core/paths.ts";
import { child, hasToken, namedChildren, nodesWhere, textOf, type Flat } from "../../engine/syntax.ts";
import { dotted, namesOf, TYPE_DECLARATIONS } from "./nodes.ts";

/** "" for the default package. */
const packageOf = (t: Flat): string => {
    const pd = namedChildren(t, 0).find((c) => t.type[c] === "package_declaration");
    const name = pd !== undefined ? namedChildren(t, pd).find((c) => t.type[c] === "scoped_identifier" || t.type[c] === "identifier") : undefined;
    return name !== undefined ? dotted(t, name).join(".") : "";
};

/** A file's folder less its package's folders; null when they differ. */
const rootOf = (path: string, pkg: string): string | null => {
    const dir = dirOf(path);
    if (!pkg) return dir;
    const pkgDir = pkg.replaceAll(".", "/");
    if (dir === pkgDir) return "";
    return dir.endsWith(`/${pkgDir}`) ? dir.slice(0, -pkgDir.length - 1) : null;
};

const SOURCE_SET = /^(.*\/)?src\/([^/]+)\/java$/;

/**
 * A file's own root first; a test root (`…/src/<set>/java`) also sees `…/src/main/java`. Never another module's: which
 * modules a build puts on the classpath the files don't say.
 */
export const rootsSeen = (root: string): string[] => {
    const m = SOURCE_SET.exec(root);
    return m && m[2] !== "main" ? [root, `${m[1] ?? ""}src/main/java`] : [root];
};

export const packageFile = (pkg: string, name: string): string => [...namesOf(pkg), `${name}.java`].join("/");

/** The top-level type is the first part written with a capital, Java's convention for types. */
export const typeFile = (segs: readonly string[]): { pkg: string; top: string; rel: string; nested: string[] } | null => {
    if (segs.length === 0) return null;
    const capital = segs.findIndex((s) => /^[A-Z]/.test(s));
    const i = capital < 0 ? segs.length - 1 : capital;
    return { pkg: segs.slice(0, i).join("."), top: segs[i], rel: [...segs.slice(0, i), `${segs[i]}.java`].join("/"), nested: segs.slice(i + 1) };
};

export type Outline = {
    pkg: string;
    root: string | null;
    /** `import a.b.C;` */
    singles: RulesImport[];
    /** `import static a.b.C.m;` */
    statics: RulesImport[];
    /** `import static a.b.C.*;` */
    staticStars: RulesImport[];
    /** Local and nested ones too. */
    declared: ReadonlySet<string>;
    tops: ReadonlySet<string>;
    params: ReadonlySet<string>;
    lombok: boolean;
};

export const outlineOf = memoize(
    (f: RulesFile): Outline => {
        const t = f.flat;
        const pkg = packageOf(t);
        const isStatic = (i: RulesImport) => hasToken(t, i.stmt, "static");
        const declarations = nodesWhere(t, (n) => TYPE_DECLARATIONS.has(t.type[n]));
        const nameOf = (n: number) => textOf(t, child(t, n, "name"));
        const declared = new Set(declarations.map(nameOf));
        const tops = new Set(declarations.filter((n) => t.parent[n] === 0).map(nameOf));
        const params = new Set(nodesWhere(t, (n) => t.type[n] === "type_parameter").flatMap((n) => namedChildren(t, n).filter((c) => t.type[c] === "type_identifier").map((c) => textOf(t, c))));
        return {
            pkg,
            root: rootOf(f.path, pkg),
            singles: f.imports.filter((i) => i.name !== "*" && !isStatic(i)),
            statics: f.imports.filter((i) => i.name !== "*" && isStatic(i)),
            staticStars: f.imports.filter((i) => i.name === "*" && isStatic(i)),
            declared,
            tops,
            params,
            lombok: f.imports.some((i) => i.spec === "lombok" || i.spec.startsWith("lombok.")) || t.text.includes("@lombok."),
        };
    },
    { cache: new WeakMap() }
);
