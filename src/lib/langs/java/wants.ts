// One file per name, in the first root a file sees that may hold it; none in the JDK's packages.

import type { RulesFile, RulesImport } from "../../engine/rule-table.ts";
import { inDir } from "../../core/paths.ts";
import type { ModuleContext } from "../../engine/pack.ts";
import { ancestorOfType, nodesWhere, textOf } from "../../engine/syntax.ts";
import { JAVA_LANG, jdkPackage } from "./library.ts";
import { mayBeType, namesOf, supertypeNodes, typeParts, TYPE_DECLARATIONS } from "./nodes.ts";
import { outlineOf, packageFile, rootsSeen, typeFile, type Outline } from "./roots.ts";
import { uniq } from "../../../vendor/es-toolkit.ts";

/** What a declaration's header (its types, parameters, bounds) never holds. */
const BODY_BLOCKS = new Set(["block", "constructor_body", "lambda_expression", "static_initializer"]);

/** Each file is wanted in the first root the file sees not known to lack it: each lookup gives the file it wants, or none. */
type Lookups = {
    imported: ReadonlyMap<string, RulesImport>;
    /** A type of the file's own package. */
    besides: (name: string) => string[];
    byFqn: (segs: readonly string[]) => string[];
    /** The file a written type's first name leads to, where the names in `declared` aren't the type's own. */
    written: (segs: readonly string[], declared: ReadonlySet<string>) => string[];
};

const lookupsOf = (o: Outline, root: string, ctx: ModuleContext): Lookups => {
    const own = rootsSeen(root);
    const imported = new Map([...o.singles, ...o.statics].map((i) => [i.local, i]));
    const fileIn = (rel: string, pkg: string): string[] => {
        if (/^javax?\./.test(`${pkg}.`) || jdkPackage(pkg)) return [];
        const r = own.find((r) => ctx.exists(inDir(r, rel)) !== false);
        return r !== undefined ? [inDir(r, rel)] : [];
    };
    const byFqn = (segs: readonly string[]): string[] => {
        const tf = typeFile(segs);
        return tf ? fileIn(tf.rel, tf.pkg) : [];
    };
    const besides = (name: string): string[] => fileIn(packageFile(o.pkg, name), o.pkg);
    const written = (segs: readonly string[], declared: ReadonlySet<string>): string[] => {
        const [first] = segs;
        if (!first || declared.has(first) || o.params.has(first)) return [];
        const i = imported.get(first);
        if (i) return byFqn([...namesOf(i.spec), ...(o.singles.includes(i) ? [first] : [])]);
        if (/^[A-Z]/.test(first)) return besides(first);
        return segs.length > 1 ? byFqn(segs) : [];
    };
    return { imported, besides, byFqn, written };
};

const wantNamesUsed = (f: RulesFile, o: Outline, look: Lookups): string[] => {
    const t = f.flat;
    const unseen = (name: string) => !o.declared.has(name) && !o.params.has(name) && !look.imported.has(name);
    return [
        ...o.singles.flatMap((i) => look.byFqn([...namesOf(i.spec), i.local])),
        ...[...o.statics, ...o.staticStars].flatMap((i) => look.byFqn(namesOf(i.spec))),
        ...f.sites.filter((s) => s.shape === "bare" && /^[A-Z]/.test(s.name) && mayBeType(t, s.node) && unseen(s.name)).flatMap((s) => look.besides(s.name)),
        // A qualified type, `a.b.Foo` or `Outer.Inner`.
        ...nodesWhere(t, (n) => t.type[n] === "scoped_type_identifier" && t.type[t.parent[n]] !== "scoped_type_identifier").flatMap((n) => look.written(typeParts(t, n), o.declared)),
    ];
};

/** The java.lang names a declaration's header writes (`String`, `Error`), to know the file's package holds none of them. */
const wantHeaderJavaLang = (f: RulesFile, o: Outline, look: Lookups): string[] => {
    const t = f.flat;
    const headerJavaLang = (n: number) => {
        const name = textOf(t, n);
        return JAVA_LANG.has(name) && !o.declared.has(name) && !look.imported.has(name) && ancestorOfType(t, n, BODY_BLOCKS) < 0;
    };
    return nodesWhere(t, (n) => t.type[n] === "type_identifier")
        .filter(headerJavaLang)
        .flatMap((n) => look.besides(textOf(t, n)));
};

/** A class's supertypes, written where its members, and so a nested type of its own, aren't in scope; a changed file's anonymous classes' too. */
const wantSupertypes = (f: RulesFile, o: Outline, look: Lookups, changed: boolean): string[] => {
    const t = f.flat;
    const classes = nodesWhere(t, (n) => TYPE_DECLARATIONS.has(t.type[n]) || (changed && t.type[n] === "class_body" && t.type[t.parent[n]] === "object_creation_expression"));
    return classes.flatMap((n) => supertypeNodes(t, n).flatMap((s) => look.written(typeParts(t, s), o.tops)));
};

/** Asked again after each round of reads. */
export const javaWants = (files: readonly RulesFile[], ctx: ModuleContext, changed: (path: string) => boolean): string[] =>
    uniq(
        files.flatMap((f) => {
            const o = outlineOf(f);
            // A file of a JDK package names nothing (see `resolver.ts`): nothing to read for it.
            if (o.root === null || jdkPackage(o.pkg)) return [];
            const look = lookupsOf(o, o.root, ctx);
            const isChanged = changed(f.path);
            return [...(isChanged ? wantNamesUsed(f, o, look) : wantHeaderJavaLang(f, o, look)), ...wantSupertypes(f, o, look, isChanged)];
        })
    );
