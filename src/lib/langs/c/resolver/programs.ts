/**
 * Whether the build files read compile and link a definition's file wherever they build the caller's: a build that
 * compiles it in some builds only, builds the caller into programs that differ, or links it through one backend's
 * library may give the call another definition.
 */

import { dirOf, fileName } from "../../../core/paths.ts";
import { memoize, uniq, uniqBy } from "../../../../vendor/es-toolkit.ts";
import { sourceNames, type Source, type Target } from "../build.ts";
import type { Reads } from "./reads.ts";

/** A folder or a file name part naming a platform, a processor or a variant: a definition there is one of several the build picks from. */
const PLATFORM = /^(?:win|win32|win64|w32|w64|windows|wince|winnt|nt|msvc|unix|posix|linux|darwin|mac|macos|macosx|osx|apple|ios|bsd|freebsd|netbsd|openbsd|dragonfly|solaris|sunos|illumos|aix|hpux|android|wasm|wasi|emscripten|vms|os2|os400|amiga|amigaos|msdos|dos|djgpp|cygwin|mingw|haiku|qnx|zos|hurd|fuchsia|nacl|vxworks|rtems|nuttx|zephyr|freertos|epoll|kqueue|evport|iocp|uring|devpoll|pthread|pthreads|threads|nothreads|generic|fallback|portable|ref|stub|stubs|dummy|mock|mocks|fake|x86|x86_64|x64|amd64|i386|i686|ia32|arm|arm32|arm64|aarch64|armv7|armv8|neon|sve|sve2|sse|sse2|sse3|ssse3|sse4|sse41|sse42|avx|avx2|avx512|simd|mmx|altivec|vsx|ppc|ppc64|powerpc|mips|mips64|riscv|riscv64|rvv|s390|s390x|sparc|loongarch|loongarch64|lsx|lasx)$/i;

export const platformsOf = (path: string): string[] =>
    path
        .split(/[/._-]/)
        .filter((s) => PLATFORM.test(s))
        .map((s) => s.toLowerCase());

const stemOf = (path: string): string => fileName(path).replace(/\.c$/, "");
/** What a file name adds to a stem before or after it (`_w32` of `io_w32`, `win32_` of `win32_io`); "" where neither end holds the stem. */
const affixOf = (name: string, stem: string): string => {
    if (name.startsWith(stem)) return name.slice(stem.length);
    return name.endsWith(stem) ? name.slice(0, -stem.length) : "";
};
/** Whether a source a build file names is a platform's or a variant's file of a definition's stem: `win32/io.c`, `io_w32.c`, `win32_io.c`. */
const variantOf = (x: Source, stem: string, path: string): boolean => {
    if (x.match) return false;
    const name = stemOf(x.name);
    if (name === stem) return x.name.split("/").slice(0, -1).some((p) => PLATFORM.test(p)) && !sourceNames(x, path);
    const affix = affixOf(name, stem);
    return /^[_.-]|[_.-]$/.test(affix) && PLATFORM.test(affix.replace(/^[_.-]|[_.-]$/g, ""));
};


export const createPrograms = ({ folderOf }: Reads) => {
    const foldersOf = (caller: string, definer: string): string[] => uniq([dirOf(caller), dirOf(definer)]);

    /**
     * Whether a build file read for the caller's or the definition's folder (one the search for a linked target read
     * too) compiles the definition's file in some builds only: names it in a conditional's branch (or a generator
     * expression, a function's body, a Kbuild list, a glob a filter narrows, a name or a folder a variable picks, a
     * default the user may change), or names beside it a source of its stem and a platform's or a variant's word
     * (`io.c` and `io_w32.c`, `win32_io.c`, `win32/io.c`): a build may compile that one instead.
     */
    const builtOnSome = (caller: string, path: string): boolean => {
        const sources = foldersOf(caller, path).flatMap((d) => folderOf(d).sources);
        const named = sources.filter((x) => sourceNames(x, path));
        if (named.length === 0) return false;
        if (named.some((x) => x.conditional)) return true;
        const stem = stemOf(path);
        return sources.some((x) => variantOf(x, stem, path));
    };

    /**
     * The sources of each program and library the build files of some folders make: those it names and those of the
     * targets it links that the files read make (`sources`), and those of the targets it links in a conditional's
     * branch alone (`branch`).
     */
    const targetsOf = memoize((dirs: string): { sources: Source[]; branch: Source[] }[] => {
        const targets = uniqBy(
            dirs.split("\n").flatMap((d) => folderOf(d).targets),
            (t) => `${t.file}\n${t.name}`,
        );
        const byName = new Map(targets.map((t) => [t.name, t]));
        const sourcesOf = (t: Target, walked: Set<Target>): Source[] => {
            walked.add(t);
            return [
                ...t.sources,
                ...t.uses.flatMap((u) => {
                    const used = byName.get(u);
                    return used && !walked.has(used) ? sourcesOf(used, walked) : [];
                }),
            ];
        };
        return targets.map((t) => ({
            sources: sourcesOf(t, new Set()),
            branch: t.branch.flatMap((u) => {
                const used = byName.get(u);
                return used ? sourcesOf(used, new Set([t])) : [];
            }),
        }));
    });
    const holdersOf = (caller: string, definer: string) => targetsOf(foldersOf(caller, definer).join("\n")).filter((t) => t.sources.some((x) => sourceNames(x, caller)));

    /** Whether a C file is built into two or more programs or libraries of different sources, and one doesn't take the definition's file: there, the call may name another. */
    const programsDiffer = (caller: string, definer: string): boolean => {
        const holding = holdersOf(caller, definer).map((t) => t.sources);
        if (holding.length < 2 || holding.every((s) => s.some((x) => sourceNames(x, definer)))) return false;
        // Targets of one list (a static and a shared library of the same files) choose nothing between them.
        return new Set(holding.map((s) => uniq(s.map((x) => `${x.from}/${x.name}`)).sort().join("\n"))).size > 1;
    };

    /** Whether a program or library that builds the caller's file takes the definition's file only through a library it links in a conditional's branch (one backend of several). */
    const linkedOnSome = (caller: string, definer: string): boolean => holdersOf(caller, definer).some((t) => !t.sources.some((x) => sourceNames(x, definer)) && t.branch.some((x) => sourceNames(x, definer)));

    return { builtOnSome, programsDiffer, linkedOnSome };
};
