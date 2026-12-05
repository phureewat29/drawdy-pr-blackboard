import type { RulesFile } from "../../engine/rule-table.ts";
import type { ModuleContext } from "../../engine/pack.ts";
import { getOrMake } from "../../core/maps.ts";
import { memoize, once } from "../../../vendor/es-toolkit.ts";
import { classifier } from "./classify.ts";
import { extensionsOf, nameNode, nsPath, platformsOf, rootOf, rootsFrom, type Platform } from "./forms.ts";
import { meant, readOutline, type Outline } from "./outline.ts";
import { walkUses } from "./walk.ts";

export const perPlatform = <V>(make: (f: RulesFile, p: Platform) => V) => {
    const made = new Map<string, { value: V }>();
    return (f: RulesFile, p: Platform): V => getOrMake(made, `${f.path}\n${p.key}`, () => ({ value: make(f, p) })).value;
};

/** In each root `root` reaches, the first path of the namespace's file the platform tries that isn't known missing. */
export const nsPaths = (ns: string, root: string, p: Platform, exists: (path: string) => boolean | undefined): string[] =>
    rootsFrom(root).flatMap((r) => extensionsOf(p).map((ext) => `${r}${nsPath(ns)}.${ext}`).find((path) => exists(path) !== false) ?? []);

/** The file of the one root that holds the namespace; "missing" when none does; null when two may, or the one isn't read. */
export const heldIn = (paths: readonly string[], byPath: ReadonlyMap<string, RulesFile>): RulesFile | "missing" | null => {
    if (paths.length === 0) return "missing";
    return paths.length === 1 ? (byPath.get(paths[0]) ?? null) : null;
};

/** ClojureScript takes a namespace's macros from its Clojure file when the code asks for them, or the namespace requires its own. */
export const asksMacros = (p: Platform, ns: string, from: Outline, held: RulesFile | "missing" | null, outlineOf: (f: RulesFile) => Outline): boolean =>
    p.host === "cljs" && (!!from.ns?.macros.has(ns) || held === "missing" || (held !== null && !!outlineOf(held).ns?.macros.has(ns)));

export const createSources = (files: readonly RulesFile[], ctx: ModuleContext) => {
    const byPath = new Map(files.map((f) => [f.path, f]));
    const exists = (path: string): boolean | undefined => (byPath.has(path) ? true : ctx.exists(path));
    const platforms = memoize((f: RulesFile) => platformsOf(f.path, f.flat));
    /** A quiet walk (no effect, no other file) tells a local, a binding or data from a `require`; undefined when no name in code may have an effect. */
    const keeps = perPlatform((f, p): ((n: number) => boolean) | undefined => {
        const quiet = readOutline(f, p, { quiet: true });
        if (!quiet.fx.code) return undefined;
        const uses = walkUses(f.flat, p, quiet, classifier(quiet, p, null));
        return (n) => uses.get(nameNode(f.flat, n)) !== null;
    });
    /** With the file's own effects only. */
    const base = perPlatform((f, p) => readOutline(f, p, { keep: keeps(f, p) }));
    const reads = once(() => files.flatMap((f) => platforms(f).map((p) => ({ f, p, o: base(f, p) }))));
    /** `ns/name` of each var a meta write makes a macro (`alter-meta!`, `.setMacro`); `*` for any. */
    const madeMacros = once((): Set<string> => new Set(reads().flatMap(({ o }) => o.fx.macroVars.flatMap((s) => meant(o, s).map(([ns, name]) => `${ns}/${name}`)))));
    /** As the file's first platform reads its namespace. */
    const rootOfFile = memoize((f: RulesFile): string | null => {
        const ns = base(f, platforms(f)[0]).ns?.name;
        return ns === undefined ? null : rootOf(f.path, ns);
    });

    /** As `from`'s roots hold it. */
    const fileOf = (ns: string, p: Platform, from: RulesFile): RulesFile | "missing" | null => {
        const root = rootOfFile(from);
        return root === null ? null : heldIn(nsPaths(ns, root, p, exists), byPath);
    };

    return { reads, madeMacros, platforms, keeps, base, fileOf };
};

export type Sources = ReturnType<typeof createSources>;
