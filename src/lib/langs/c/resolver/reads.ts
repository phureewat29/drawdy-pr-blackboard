import type { RulesFile } from "../../../engine/rule-table.ts";
import type { ModuleContext } from "../../../engine/pack.ts";
import { dirOf } from "../../../core/paths.ts";
import { memoize } from "../../../../vendor/es-toolkit.ts";
import { folderBuild, sourceNames, type BuildCache, type FolderBuild } from "../build.ts";
import { declsOf, type Decls } from "../decls.ts";
import { IDENT, tokens } from "../expand.ts";
import type { Search } from "../includes.ts";
import { macroText, readPreproc, spansOutside, type Macro, type Preproc } from "../preproc.ts";

/** Files whose text may define macros or declare names for C code. */
export const SOURCE = /\.(?:c|h|cc|cpp|cxx|c\+\+|hh|hpp|hxx|h\+\+|inc|def|inl|ipp|tcc|x)$/i;
/** C's source files: `.c`, the case kept, as `.C` is C++. */
export const C_SOURCE = /\.c$/;
/** The files C's grammar parses: `.c` in either case. */
export const C_PARSED = /\.c$/i;

/**
 * `open`: a macro's name can't be placed, a usage requirement can't be found, or another build system's file is there.
 * `known`: each build file that may be there was asked for. `forced`: the headers read before the file. `key`: alike
 * for alike builds.
 */
type Build = { search: Search; defines: Macro[]; open: boolean; known: boolean; forced: string[]; cxx: boolean; key: string };

export type Reads = ReturnType<typeof createReads>;

export const createReads = (files: readonly RulesFile[], ctx: ModuleContext) => {
    const byPath = new Map(files.map((f) => [f.path, f]));
    /** Parsed or not (a file the parser rejects). */
    const read = new Set([...ctx.paths, ...ctx.known, ...byPath.keys()]);
    const text = (path: string): string | undefined => byPath.get(path)?.flat.text ?? ctx.text(path);
    const exists = (path: string): boolean | undefined => (read.has(path) ? true : ctx.exists(path));
    const pre = memoize((path: string): Preproc => readPreproc(text(path) ?? ""));
    const decls = memoize((f: RulesFile): Decls => declsOf(f.flat));

    /** The identifiers a file read as text alone holds in its code: its comments, strings and directives aside. */
    const wordsOf = memoize((path: string): Set<string> => {
        const body = text(path) ?? "";
        return new Set(spansOutside(pre(path).directives, 0, body.length).flatMap(([from, to]) => tokens(body, from, to).filter((tok) => IDENT.test(tok))));
    });

    // Each build file is read once for all folders.
    const buildCache: BuildCache = new Map();
    const folderOf = memoize((dir: string): FolderBuild => folderBuild(dir, text, exists, buildCache));
    const buildOf = memoize((path: string): Build => {
        const f = folderOf(dirOf(path));
        const cxx = f.cxx === "all" || f.cxx.some((x) => sourceNames(x, path));
        const open = f.openDefines || f.foreign;
        const key = JSON.stringify([[...f.search.dirs].sort(), f.search.open, f.defines.map(macroText).sort(), [...f.forced].sort(), open]);
        return { search: f.search, defines: f.defines, open, known: f.pending.length === 0, forced: f.forced, cxx, key };
    });

    return { files, byPath, read, text, exists, pre, decls, wordsOf, folderOf, buildOf };
};
