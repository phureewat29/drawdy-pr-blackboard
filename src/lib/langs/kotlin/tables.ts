import { groupToMap } from "../../core/maps.ts";
import type { RulesFile } from "../../engine/rule-table.ts";
import type { ModuleContext } from "../../engine/pack.ts";
import { castersOfText, castersOfTree, declaredNames, javaClasses, misread, packageOfText } from "./doubt.ts";
import type { KClass, KDecl, KFile } from "./model.ts";
import { outlineOf, type ClassDecl } from "./outline.ts";

/** A Kotlin or Java file the board has the text of, with no tree read. */
type Unread = { path: string; text: string; java: boolean };

// `unhides`: `@Suppress("INVISIBLE_MEMBER", …)` lets the file reach declarations it can't see.
const kotlinFiles = (files: readonly RulesFile[]): Map<RulesFile, KFile> =>
    new Map(files.map((g): [RulesFile, KFile] => [g, { g, t: g.flat, path: g.path, o: outlineOf(g.flat), doubt: misread(g.flat), unhides: /INVISIBLE_/.test(g.flat.text) }]));

const unreadOf = (all: readonly KFile[], ctx: ModuleContext): Unread[] => {
    const parsed = new Set(all.map((f) => f.path));
    return [...ctx.paths].flatMap((path) => {
        const java = path.endsWith(".java");
        if ((!path.endsWith(".kt") && !java) || parsed.has(path)) return [];
        const text = ctx.text(path);
        return text === undefined ? [] : [{ path, text, java }];
    });
};

/** The names each package's untrusted files may declare (misread trees, Kotlin files not parsed, Java files' classes): a lookup of one there is unknown. */
const doubtsOf = (all: readonly KFile[], unread: readonly Unread[]): Map<string, Set<string>> => {
    const sources = [...all.filter((f) => f.doubt).map((f) => ({ pkg: f.o.pkg, names: declaredNames(f.t.text) })), ...unread.map((u) => (u.java ? javaClasses(u.text) : { pkg: packageOfText(u.text), names: declaredNames(u.text) }))];
    return new Map([...groupToMap(sources, (s) => s.pkg)].map(([pkg, ss]) => [pkg, new Set(ss.flatMap((s) => [...s.names]))]));
};

/** Functions and properties whose contract may smart cast, from every Kotlin file: by a trusted file's tree, else by its text. */
const castersOf = (all: readonly KFile[], unread: readonly Unread[]): Set<string> =>
    new Set([...all.flatMap((f) => (f.doubt ? null : castersOfTree(f.t)) ?? castersOfText(f.t.text)), ...unread.filter((u) => !u.java).flatMap((u) => castersOfText(u.text))]);

const nestedPath = (d: ClassDecl): string[] => [...(d.owner ? nestedPath(d.owner) : []), d.name];

/** A hidden declaration (`@Deprecated(level = HIDDEN)`) is none. */
const declarationsOf = (usable: readonly KFile[]) => {
    const classes = usable.flatMap((f) => f.o.classes.filter((d) => !d.hidden).map((d): KClass => ({ f, d, fqn: [f.o.pkg, ...nestedPath(d)].filter(Boolean).join(".") })));
    const tops = usable.flatMap((f) => [...f.o.top.values()].flat().filter((d) => !d.hidden).map((d): KDecl => ({ f, d })));
    return {
        byFqn: groupToMap(classes, (kc) => kc.fqn),
        classOfDecl: new Map<ClassDecl, KClass>(classes.map((kc) => [kc.d, kc])),
        top: groupToMap(tops, (k) => `${k.f.o.pkg}\n${k.d.name}`),
    };
};

const annotationsOf = (usable: readonly KFile[]) => {
    const annotations = usable.flatMap((f) => f.o.classes.filter((c) => c.kind === "annotation"));
    return { annotationClasses: new Set(annotations.map((c) => c.name)), dslMarkers: new Set(annotations.filter((c) => c.annotations.includes("DslMarker")).map((c) => c.name)) };
};

export const indexTables = (files: readonly RulesFile[], ctx: ModuleContext) => {
    const kfiles = kotlinFiles(files);
    const all = [...kfiles.values()];
    const usable = all.filter((f) => !f.doubt);
    const unread = unreadOf(all, ctx);
    return { kfiles, usable, doubtWords: doubtsOf(all, unread), casters: castersOf(all, unread), ...declarationsOf(usable), ...annotationsOf(usable) };
};

export type Tables = ReturnType<typeof indexTables>;
