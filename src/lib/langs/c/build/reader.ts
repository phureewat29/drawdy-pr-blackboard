import { getOrMake } from "../../../core/maps.ts";
import { dirOf, inDir } from "../../../core/paths.ts";
import { readCMakeWithIncludes } from "./cmake.ts";
import { emptyFileBuild, type FileBuild } from "./file-build.ts";
import { readMake } from "./make.ts";
import { readMeson } from "./meson.ts";

/** `pending`: the files not asked for yet. */
export type Read = { build: FileBuild; files: string[]; pending: string[] };
export type BuildCache = Map<string, Read>;
/** A build system whose files add folders: CMake's `add_subdirectory()`, Meson's `subdir()`. */
export type Project = "cmake" | "meson";

type Into = Pick<Read, "files" | "pending">;

/** Each build file read once for every folder that asks. */
export const createReader = (text: (path: string) => string | undefined, exists: (path: string) => boolean | undefined, cache: BuildCache) => {
    /** A file's text, its path put in `into`'s lists; undefined where not asked yet, null where absent. */
    const readInto = (p: string, into: Into): string | null | undefined => {
        const e = exists(p);
        const t = e ? text(p) : undefined;
        // A file there but not read (past the read's length limit) is as one not asked for yet: its unit draws nothing.
        if (e === undefined || (e && t === undefined)) {
            into.pending.push(p);
            return undefined;
        }
        if (t === undefined) return null;
        into.files.push(p);
        return t;
    };
    /** The build file at `path` as `read` takes it, after the files `into` lists; `absent` where it isn't read. */
    const readWith = (path: string, into: Into, read: (text: string, readMore: (path: string) => string | null | undefined) => FileBuild, absent: FileBuild): Read => {
        const t = readInto(path, into);
        const build = typeof t === "string" ? read(t, (p) => readInto(p, into)) : absent;
        return { build, ...into };
    };
    const makeAt = (path: string): Read => getOrMake(cache, `make\n${path}`, () => readWith(path, { files: [], pending: [] }, (t, more) => readMake(path, t, more), emptyFileBuild()));
    /** A folder's CMake file, read with the variables of those above; what they read, or wait for, its reading depends on. */
    const cmakeAt = (d: string): Read =>
        getOrMake(cache, `cmake\n${d}`, () => {
            const above = d ? cmakeAt(dirOf(d)) : { build: emptyFileBuild(), files: [], pending: [] };
            const path = inDir(d, "CMakeLists.txt");
            const outer = above.build.cmake;
            return readWith(path, { files: [...above.files], pending: [...above.pending] }, (t, more) => readCMakeWithIncludes(path, t, text, outer, more), { ...emptyFileBuild(), cmake: outer });
        });
    const mesonAt = (d: string): Read =>
        getOrMake(cache, `meson\n${d}`, () => {
            const path = inDir(d, "meson.build");
            return readWith(path, { files: [], pending: [] }, (t) => readMeson(path, t), emptyFileBuild());
        });
    const projectAt = (system: Project, d: string): Read => (system === "cmake" ? cmakeAt(d) : mesonAt(d));
    return { makeAt, projectAt };
};
