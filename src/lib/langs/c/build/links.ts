import { reachable } from "../../../core/lists.ts";
import { getOrMake } from "../../../core/maps.ts";
import { wordSet } from "../../../core/text.ts";
import { genexValues } from "./cmake/genex.ts";
import { emptyFileBuild, type FileBuild } from "./file-build.ts";
import type { Project, Read } from "./reader.ts";

/** Libraries of the C runtime and the systems, linked by name: where no build file read makes one, nothing is passed on. */
const SYSTEM_LIBS = wordSet(
    "m c dl rt pthread pthreads util stdc++ c++ c++abi gcc gcc_s atomic gcov socket nsl resolv network net execinfo kvm procstat perfstat kstat sendfile log android ws2_32 wsock32 mswsock advapi32 kernel32 user32 gdi32 shell32 ole32 oleaut32 uuid comdlg32 comctl32 crypt32 secur32 bcrypt ncrypt iphlpapi userenv ntdll normaliz wldap32 winmm dbghelp psapi version shlwapi setupapi cfgmgr32 imagehlp rpcrt4 dnsapi winhttp wininet urlmon iconv intl icucore"
);
/**
 * How many folders' build files a search for a linked target may read, the folder's own and those above it among them.
 * An assumption: read with no cap, ESP-IDF v6.0.3's widest search reads 56.
 */
const SEARCH_LIMIT = 64;

/** A link item: nothing to apply (a flag, a library's file, a package, a package's variable, a system's library), a variable that may hold anything, one to look for, an alias, or a target or dependency found. */
type Link = { kind: "skip" | "open" | "unknown" } | { kind: "alias"; names: string[] } | { kind: "target"; usage: FileBuild };

/** A folder a build file read adds (null where it can't be placed), and the build system that adds it. */
type Added = { at: string | null; system: Project };

/** `open`: a link may carry any requirement. */
type Linked = { usages: FileBuild[]; searched: Read[]; open: boolean };

const withUsage = (had: FileBuild, u: FileBuild): FileBuild => ({
    ...had,
    defines: [...had.defines, ...u.defines],
    openDefines: had.openDefines || u.openDefines,
    forced: [...had.forced, ...u.forced],
    dirs: [...had.dirs, ...u.dirs.filter((x) => !had.dirs.includes(x))],
    open: had.open || u.open,
    links: [...had.links, ...u.links],
    cxx: u.cxx === "all" ? "all" : had.cxx,
});

const createIndex = (builds: readonly FileBuild[]) => {
    // A target's requirements are replaced, never changed: those already taken stay as they were taken.
    const made = new Map<string, FileBuild>();
    const imported = new Set<string>();
    const aliases = new Map<string, string[]>();
    const learned: FileBuild[] = [];
    /** The packages the build finds (`find_package(OpenSSL)`, `pkg_check_modules(FOO …)`). */
    const packages = new Set(builds.flatMap((b) => [...b.cmake.found]));
    const learn = (build: FileBuild) => {
        learned.push(build);
        build.made.forEach((t) => getOrMake(made, t, emptyFileBuild));
        build.usage.forEach((u, t) => made.set(t, withUsage(made.get(t) ?? emptyFileBuild(), u)));
        build.imported.forEach((t) => imported.add(t));
        build.aliases.forEach((v, k) => aliases.set(k, v));
    };
    builds.forEach((b) => learn(b));
    const linkOf = (item: string): Link => {
        if (!item || /^(?:debug|optimized|general)$/.test(item) || /^-|[/\\]|\.(?:a|so|lib|dylib|framework|tbd|o|obj)$/.test(item)) return { kind: "skip" };
        if (/\$\{/.test(item)) return { kind: /(?:LIBRARIES|LIBRARY|LIBS|LIB|LDFLAGS)\}/.test(item) ? "skip" : "open" };
        const names = aliases.get(item);
        if (names) return { kind: "alias", names };
        const usage = made.get(item);
        if (usage) return { kind: "target", usage };
        // A target a package the build finds defines (`OpenSSL::SSL` after `find_package(OpenSSL)`, pkg-config's), or one imported, is the package's; another `::` name is looked for, and is a package's only where no folder makes it.
        if (imported.has(item) || (item.includes("::") && (packages.has(item.split("::")[0]) || item.startsWith("PkgConfig::")))) return { kind: "skip" };
        return { kind: SYSTEM_LIBS.has(item) ? "skip" : "unknown" };
    };
    /** Whether a build file read makes a library whose name it can't place, that may be this one. */
    const mayBeUnnamed = (item: string): boolean => learned.some((b) => b.unnamed || (b.unnamedPlain && !item.includes("::")));
    return { learn, linkOf, mayBeUnnamed };
};

/**
 * What a folder's build links: the usage requirements of the targets and Meson dependencies it finds, passed on in
 * turn. A linked target the files read don't make is looked for by following the folders they add (`added`; those of
 * the folder's `chain` are read already), up to a limit; one found nowhere they reach is a library of the system,
 * unless a folder couldn't be placed or the limit was met: then the macros are open.
 */
export const linksOf = (builds: readonly FileBuild[], added: readonly Added[], chain: readonly string[], projectAt: (system: Project, dir: string) => Read): Linked => {
    const linked = builds.flatMap((b) => b.links);
    if (linked.length === 0) return { usages: [], searched: [], open: false };
    const index = createIndex(builds);
    const applied = new Set<string>();
    const unknown = new Set<string>();
    const usages: FileBuild[] = [];
    /** The links that may carry any usage requirement: a variable that may hold anything, a generator expression it can't read (`$<TARGET_PROPERTY:…>`). */
    const opening = new Set<string>();
    const apply = (item: string, link: Extract<Link, { kind: "alias" | "target" }>): string[] => {
        if (applied.has(item)) return [];
        applied.add(item);
        if (link.kind === "alias") return link.names;
        usages.push(link.usage);
        return link.usage.links;
    };
    /** What each value passes on joins `items`. */
    const readLink = (raw: string, items: string[]): void => {
        const values = genexValues(raw);
        if (!values) opening.add(raw);
        // hot path: as forEach, linksOf over ESP-IDF's 3,478 folders measured 7% slower; as flatMap, 14%
        for (const value of values ?? []) {
            const item = value.trim();
            const link = index.linkOf(item);
            if (link.kind === "open") opening.add(item);
            if (link.kind === "unknown") unknown.add(item);
            if (link.kind === "alias" || link.kind === "target") items.push(...apply(item, link));
        }
    };
    /** Reads link items and all they pass on, breadth first: `items` grows as it is read. */
    const resolve = (items: string[]): void => {
        // hot path: as reachable, linksOf over ESP-IDF's 3,478 folders measured 30% slower, and folderBuild 3%
        for (const raw of items) readLink(raw, items);
    };
    resolve(linked);
    // One the files read don't make: follow the folders the build adds, each read with the build system that adds it (a CMake folder's `meson.build` is never asked for), until it is found or they run out.
    const visited = new Set(chain.flatMap((d) => [`cmake\n${d}`, `meson\n${d}`]));
    const searched: Read[] = [];
    const search = { atLimit: false };
    /** Reads a folder the build adds while a link is unknown, and again what it links: the folders it adds in turn. */
    const readAdded = ({ at, system }: Added): Added[] => {
        const key = `${system}\n${at}`;
        if (unknown.size === 0 || at === null || visited.has(key)) return [];
        if (chain.length + searched.length >= SEARCH_LIMIT) {
            search.atLimit = true;
            return [];
        }
        visited.add(key);
        const got = projectAt(system, at);
        searched.push(got);
        index.learn(got.build);
        const retry = [...unknown];
        unknown.clear();
        resolve(retry);
        return got.build.subdirs.map((d) => ({ at: d, system }));
    };
    reachable(added, readAdded);
    const complete = !search.atLimit && added.every((a) => a.at !== null) && searched.every((got) => !got.build.subdirs.includes(null));
    const waiting = searched.some((got) => got.pending.length > 0);
    // Found nowhere the build reaches: a CMake name is a library of the system's, where the search saw everything; a Meson variable must be somewhere.
    const left = [...unknown].filter((t) => t.startsWith("@meson:") || !complete || index.mayBeUnnamed(t));
    return { usages, searched, open: opening.size > 0 || (left.length > 0 && !waiting) };
};
