import { groupToMap } from "../../../core/maps.ts";
import { dirOf, inDir, normalize } from "../../../core/paths.ts";
import { uniq, uniqBy } from "../../../../vendor/es-toolkit.ts";
import { definitionKey, type Macro } from "../preproc.ts";
import type { Source, Target } from "./sources.ts";

/** `unknown`: set in ways the board doesn't follow; `found`: those of them a `find_…` sets (a system's library). */
export type CMakeVars = { vars: Map<string, string[]>; unknown: Set<string>; found: Set<string>; moduleDirs: string[] };

export type FileBuild = {
    /** Include folders, relative to the repository, and whether one couldn't be placed. */
    dirs: string[];
    open: boolean;
    defines: Macro[];
    /** Whether a definition's name couldn't be placed. */
    openDefines: boolean;
    /** The build files it includes; CMake's modules by name, and the folders they are looked for in. */
    includes: string[];
    modules: string[];
    moduleDirs: string[];
    /** Headers the compiler reads before each source: `-include`, `-imacros`, `/FI`, precompiled headers. */
    forced: string[];
    /** The C files it compiles as C++, or `all` (`-x c++`, `CC = g++`). */
    cxx: Source[] | "all";
    sources: Source[];
    targets: Target[];
    /** What it links: CMake targets and libraries, Meson dependencies (as `@meson:` variables); and what each target or dependency gives those that link it. */
    links: string[];
    usage: Map<string, FileBuild>;
    /** Targets it makes, those it imports, and aliases (each target an alias may stand for). */
    made: Set<string>;
    imported: Set<string>;
    aliases: Map<string, string[]>;
    /** Whether it makes a library, or gives usage requirements to a target, whose name it can't place. */
    unnamed: boolean;
    /** Whether it makes a library (no alias, none imported) whose name it can't place: any plain name, none with `::`. */
    unnamedPlain: boolean;
    /** The folders `add_subdirectory()` or `subdir()` reads next; null where one can't be placed. */
    subdirs: (string | null)[];
    /** CMake's variables as they stand after it. */
    cmake: CMakeVars;
};

/** What one line, command or call of a build file writes, its sets and maps as lists: the file's FileBuild is its parts, joined. */
export type Part = Partial<Omit<FileBuild, "usage" | "made" | "imported" | "aliases" | "cmake">> & {
    /** A target named, made even where it gives nothing, with what it gives those that link it. */
    usage?: (readonly [target: string, given: readonly Part[]])[];
    made?: string[];
    imported?: string[];
    aliases?: (readonly [alias: string, targets: string[]])[];
};

export const givenTo = (target: string, given: readonly Part[]): Part => ({ usage: [[target, given]] });

const joinTarget = (pieces: readonly Target[]): Target => ({
    name: pieces[0].name,
    file: pieces[0].file,
    sources: pieces.flatMap((t) => t.sources),
    uses: pieces.flatMap((t) => t.uses),
    branch: pieces.flatMap((t) => t.branch),
});

/** A build file's parts as its FileBuild: lists in order, an include folder once; a flag any part sets; a target's pieces, and what a target gives, joined where the target is first named. */
export const joinParts = (parts: readonly Part[]): FileBuild => {
    const cxx = parts.map((p) => p.cxx ?? []);
    const named = cxx.filter((c): c is Source[] => c !== "all");
    const usage = groupToMap(parts.flatMap((p) => p.usage ?? []), ([target]) => target);
    const targets = groupToMap(parts.flatMap((p) => p.targets ?? []), (t) => t.name);
    return {
        dirs: uniq(parts.flatMap((p) => p.dirs ?? [])),
        open: parts.some((p) => p.open === true),
        defines: parts.flatMap((p) => p.defines ?? []),
        openDefines: parts.some((p) => p.openDefines === true),
        includes: parts.flatMap((p) => p.includes ?? []),
        modules: parts.flatMap((p) => p.modules ?? []),
        moduleDirs: uniq(parts.flatMap((p) => p.moduleDirs ?? [])),
        forced: parts.flatMap((p) => p.forced ?? []),
        cxx: named.length < cxx.length ? "all" : named.flat(),
        sources: parts.flatMap((p) => p.sources ?? []),
        targets: [...targets.values()].map(joinTarget),
        links: parts.flatMap((p) => p.links ?? []),
        usage: new Map([...usage].map(([target, entries]) => [target, joinParts(entries.flatMap(([, given]) => given))])),
        made: new Set(parts.flatMap((p) => p.made ?? [])),
        imported: new Set(parts.flatMap((p) => p.imported ?? [])),
        aliases: new Map(parts.flatMap((p) => p.aliases ?? [])),
        unnamed: parts.some((p) => p.unnamed === true),
        unnamedPlain: parts.some((p) => p.unnamedPlain === true),
        subdirs: parts.flatMap((p) => p.subdirs ?? []),
        cmake: { vars: new Map(), unknown: new Set(), found: new Set(), moduleDirs: [] },
    };
};

export const emptyFileBuild = (): FileBuild => joinParts([]);

/**
 * How many values one CMake argument may stand for, and how long one expansion may grow: past either, the unit's macros
 * are open. Assumptions: read with no cap, ESP-IDF v6.0.3's C folders need at most 273 values and 6,069 characters.
 */
export const VALUES_CAP = 512;
export const CHARS_CAP = 65_536;

/**
 * How many rounds of included files (Make's fragments, CMake's `include()`) are read in: a chain past them may write
 * anything. An assumption: read with no cap, ESP-IDF v6.0.3's C folders need three at most.
 */
export const INCLUDE_ROUNDS = 6;

const depthAfter = (depth: number, text: string, opens: RegExp, closes: RegExp): number => {
    if (opens.test(text)) return depth + 1;
    return closes.test(text) ? Math.max(0, depth - 1) : depth;
};

export const depthsAfter = (texts: readonly string[], opens: RegExp, closes: RegExp): number[] =>
    texts.reduce<number[]>((depths, text) => {
        depths.push(depthAfter(depths.at(-1) ?? 0, text, opens, closes));
        return depths;
    }, []);

/** A bound an expansion may meet: once `hit`, nothing more is read and the unit's macros are open. */
export type Bound = { hit: boolean };

export type Reading = {
    path: string;
    dir: string;
    /** The text, its lines spliced. */
    body: string;
    bound: Bound;
    /** A path from the build file's folder, or null where it leaves the repository. */
    place: (rel: string) => string | null;
    /**
     * An include folder. One outside the repository holds a system's or a library's headers; one written with a
     * variable leaves the search open, unless `system`: searched after every `-I` folder, it hides none.
     */
    keep: (rel: string, system?: boolean) => Part;
};

export const readingOf = (path: string, text: string): Reading => {
    const dir = dirOf(path);
    const place = (rel: string) => normalize(inDir(dir, rel));
    const keep = (rel: string, system = false): Part => {
        if (rel.startsWith("/") || /^[A-Za-z]:/.test(rel)) return {};
        if (rel.includes("$") || rel.includes("@")) return { open: !system };
        const p = place(rel);
        return p === null ? { open: true } : { dirs: [p] };
    };
    return { path, dir, body: text.replace(/\\\r?\n/g, " "), bound: { hit: false }, place, keep };
};

const bare = (s: Source) => s.name.replace(/^\.\//, "");

/** A build file's build, done: each definition once, the macros open past the bound, and no computed name the build writes (`generated`) taken for a variant. */
export const finish = (build: FileBuild, bound: Bound, generated: readonly Source[]): FileBuild => {
    const written = new Set(generated.filter((g) => g.match).map(bare));
    const kept = (list: readonly Source[]) => list.filter((s) => !(s.match && written.has(bare(s))));
    return {
        ...build,
        defines: uniqBy(build.defines, definitionKey),
        openDefines: build.openDefines || bound.hit,
        sources: kept(build.sources),
        targets: build.targets.map((t) => ({ ...t, sources: kept(t.sources) })),
    };
};

/** A folder as a path from folder `from`: `.` for itself, else under it or up to the root and down. */
export const relativeTo = (from: string, dir: string): string => {
    if (!from) return dir || ".";
    if (dir === from) return ".";
    if (dir.startsWith(`${from}/`)) return dir.slice(from.length + 1);
    return `${from.split("/").map(() => "..").join("/")}${dir ? `/${dir}` : ""}`;
};
