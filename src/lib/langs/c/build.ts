import { foldersUp, inDir } from "../../core/paths.ts";
import { err, ok, type Result } from "../../core/result.ts";
import { attempt, uniq, uniqBy } from "../../../vendor/es-toolkit.ts";
import { linksOf } from "./build/links.ts";
import { createReader, type BuildCache, type Project } from "./build/reader.ts";
import type { Source, Target } from "./build/sources.ts";
import type { Search } from "./includes.ts";
import { definitionKey, type Macro } from "./preproc.ts";

export type { BuildCache } from "./build/reader.ts";
export { sourceNames, type Source, type Target } from "./build/sources.ts";

/** Read in a C file's folder and each one above, in the order they merge. */
const BUILD_FILES: readonly (readonly [name: string, system: "make" | Project])[] = [
    ["Makefile", "make"],
    ["makefile", "make"],
    ["GNUmakefile", "make"],
    ["CMakeLists.txt", "cmake"],
    ["meson.build", "meson"],
    ["Makefile.am", "make"],
];
/** Other build systems' files: in a C file's folder, and at the repository's root. */
const FOREIGN = ["BUILD", "BUILD.bazel", "SConstruct", "SConscript", "Kbuild"];
const FOREIGN_ROOT = ["WORKSPACE", "MODULE.bazel", "SConstruct"];

export type FolderBuild = {
    search: Search;
    defines: Macro[];
    openDefines: boolean;
    forced: string[];
    cxx: Source[] | "all";
    sources: Source[];
    targets: Target[];
    /** Another build system's file there (Bazel, SCons, Kbuild): its flags can't be read. */
    foreign: boolean;
    /** The build files read for it; those not asked for yet. */
    files: string[];
    pending: string[];
};

/** A folder whose build files' reading threw: its search and its macros open. */
const unreadBuild = (): FolderBuild => ({ search: { dirs: [], open: true }, defines: [], openDefines: true, forced: [], cxx: [], sources: [], targets: [], foreign: false, files: [], pending: [] });

/**
 * The folder's build, or why its reading stopped: a read of the host's threw (`unread`), or a reader's own bug did
 * (`bug`). A host read in flight when the reading stopped is the one that threw.
 */
const readOrStop = (dir: string, text: (path: string) => string | undefined, exists: (path: string) => boolean | undefined, cache: BuildCache): Result<FolderBuild, { kind: "unread" } | { kind: "bug"; thrown: unknown }> => {
    const host = { reading: false };
    const watched =
        <T>(read: (path: string) => T) =>
        (path: string): T => {
            host.reading = true;
            const value = read(path);
            host.reading = false;
            return value;
        };
    const [thrown, build] = attempt((): FolderBuild => readFolder(dir, watched(text), watched(exists), cache));
    if (build !== null) return ok(build);
    return err(host.reading ? { kind: "unread" } : { kind: "bug", thrown });
};

/**
 * What the build files of a folder and of each folder above write for its C files, merged, each definition once, with
 * the usage requirements of what they link. A definition whose name the board can't place, a usage requirement it
 * can't find, another build system's file, a build file made to exhaust the reader, or a read of the host's that throws
 * leaves the unit's macros open: any name may be one. Flags from the command line, the environment or configure, and
 * packages the build imports, are out of reach.
 */
export const folderBuild = (dir: string, text: (path: string) => string | undefined, exists: (path: string) => boolean | undefined, cache: BuildCache = new Map()): FolderBuild => {
    const read = readOrStop(dir, text, exists, cache);
    if (read.ok) return read.value;
    if (read.error.kind === "unread") return unreadBuild();
    throw read.error.thrown;
};

const readFolder = (dir: string, text: (path: string) => string | undefined, exists: (path: string) => boolean | undefined, cache: BuildCache): FolderBuild => {
    const { makeAt, projectAt } = createReader(text, exists, cache);
    const chain = foldersUp(dir).reverse();
    const reads = chain.flatMap((d) =>
        BUILD_FILES.map(([name, system]) => {
            const path = inDir(d, name);
            return { path, system, got: system === "make" ? makeAt(path) : projectAt(system, d) };
        })
    );
    const read = reads.filter(({ path, got }) => got.files.includes(path));
    const foreign = [...FOREIGN.map((b) => inDir(dir, b)), ...FOREIGN_ROOT].map((path) => ({ path, there: exists(path) }));
    const added = read.flatMap(({ system, got }) => (system === "make" ? [] : got.build.subdirs.map((at) => ({ at, system }))));
    const builds = read.map(({ got }) => got.build);
    const linked = linksOf(builds, added, chain, projectAt);
    const merged = [...builds, ...linked.usages];
    const compiled = [...read.map(({ got }) => got), ...linked.searched];
    const cxx = merged.map((b) => b.cxx).filter((c): c is Source[] => c !== "all");
    return {
        search: { dirs: uniq(merged.flatMap((b) => b.dirs)), open: merged.some((b) => b.open) },
        defines: uniqBy(merged.flatMap((b) => b.defines), definitionKey),
        openDefines: linked.open || merged.some((b) => b.openDefines),
        forced: merged.flatMap((b) => b.forced),
        cxx: cxx.length === merged.length ? cxx.flat() : "all",
        // What the files a search for a linked target read compile, and in which programs, counts as the folder's own files' does.
        sources: compiled.flatMap(({ build }) => build.sources),
        targets: compiled.flatMap(({ build }) => build.targets),
        foreign: foreign.some(({ there }) => there === true),
        files: uniq([...reads.map(({ got }) => got), ...linked.searched].flatMap((got) => got.files)),
        pending: uniq([...reads.flatMap(({ got }) => got.pending), ...foreign.filter(({ there }) => there === undefined).map(({ path }) => path), ...linked.searched.flatMap((got) => got.pending)]),
    };
};
