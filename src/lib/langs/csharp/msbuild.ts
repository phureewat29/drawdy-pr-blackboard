/**
 * Which project compiles a C# file, as far as its MSBuild files say without running anything: the nearest project
 * file named for its folder (`src/Foo/Foo.csproj`), SDK-style (an old-style one lists its files), the nearest
 * `Directory.Build.props` and `.targets` above it, and what they import. A file is compiled for sure only when all of
 * them were read and none may take it out: a `Compile Remove` or `Exclude` that matches it (whatever its condition,
 * in a target too), an excluded pattern, default items turned off, or a pattern or an import whose path can't be read.
 */

import { isNotNil, uniq } from "../../../vendor/es-toolkit.ts";
import type { ModuleContext } from "../../engine/pack.ts";
import { firstResult } from "../../core/lists.ts";
import { lookup } from "../../core/maps.ts";
import { dirOf, fileName, foldersUp, inDir, normalize } from "../../core/paths.ts";

export const projectCandidates = (path: string): string[] =>
    foldersUp(dirOf(path))
        .filter((d) => d !== "")
        .map((d) => inDir(d, `${fileName(d)}.csproj`));

type Project = { dir: string; want: string[]; unknown: boolean; removals: RegExp[] };

const attr = (tag: string, name: string): string | null => {
    const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
    return m ? (m[1] ?? m[2]) : null;
};

const GLOB = lookup<string>({ "*": "[^/]*", "?": "[^/]", "**": "(?:.*/)?", "**/": "(?:.*/)?" });

/** An MSBuild glob as a regular expression over repository paths: `**` any folders, a folder everything in it; without case, as on Windows. */
const globRe = (pattern: string): RegExp => {
    const re = pattern.replace(/\*\*\/?|[*?]|[.+^${}()|[\]\\]/g, (m: string, at: number) => (m === "**" && at + 2 === pattern.length ? "(?:.*/)?.*" : (GLOB(m) ?? `\\${m}`)));
    return new RegExp(`^${re}(?:/.*)?$`, "i");
};

/** Properties set with no condition in the files read so far, which an import's path may name. */
const plainProperties = (xmls: readonly string[]): Map<string, string> =>
    new Map(
        xmls
            .flatMap((xml) => [...xml.matchAll(/<PropertyGroup(\s[^>]*)?>([\s\S]*?)<\/PropertyGroup>/gi)])
            .filter((g) => !/Condition/i.test(g[1] ?? ""))
            .flatMap((g) => [...g[2].matchAll(/<(\w+)(\s[^>]*)?>([^<]*)<\/\1>/g)])
            .filter((p) => !/Condition/i.test(p[2] ?? ""))
            .map((p) => [p[1].toLowerCase(), p[3].trim()])
    );

/** Marks a path that starts at the repository's root, never at the folder it is written in. */
const ROOT = "\u0000";

/** The first of some paths that exists, or may (`exists` undefined: not read yet); none asked after it. */
const firstExisting = (paths: readonly string[], ctx: ModuleContext): { path: string; exists: true | undefined } | undefined =>
    firstResult(paths, (path) => {
        const exists = ctx.exists(path);
        return exists === false ? null : { path, exists };
    });

/** The nearest `name` at or above a folder, as `GetPathOfFileAbove` finds it; null when there is none, or one not read yet may be it (`want` gets it). */
const fileAbove = (from: string, name: string, ctx: ModuleContext, want: string[]): string | null => {
    const nearest = firstExisting(foldersUp(from).map((d) => inDir(d, name)), ctx);
    if (!nearest) return null;
    if (!nearest.exists) want.push(nearest.path);
    return nearest.exists ? nearest.path : null;
};

/**
 * The repository path an MSBuild path names, relative to `base` unless it starts at a known folder
 * (`$(MSBuildThisFileDirectory)`, the project's, `GetPathOfFileAbove`'s). Null when a call or a property is left as
 * written or a property's value holds one; `want`: files whose answers would tell.
 */
const pathOf = (value: string, file: string, projectDir: string, base: string, props: ReadonlyMap<string, string>, ctx: ModuleContext, want: string[]): string | null => {
    const v = value
        .trim()
        .replace(/\$\(\[MSBuild\]::GetPathOfFileAbove\(\s*'([^']+)'\s*,\s*'([^']*)'\s*\)\)/gi, (m, name: string, start: string) => {
            const from = pathOf(start, file, projectDir, dirOf(file), props, ctx, want);
            const found = from === null ? null : fileAbove(from, name, ctx, want);
            return found === null ? m : `${ROOT}/${found}`;
        })
        .replace(/\$\((\w+)\)/g, (m, name: string) => {
            const key = name.toLowerCase();
            if (key === "msbuildthisfiledirectory") return `${ROOT}/${dirOf(file)}/`;
            if (key === "msbuildprojectdirectory") return `${ROOT}/${projectDir}`;
            return props.get(key) ?? m;
        });
    if (/[$@%]\(/.test(v)) return null;
    return normalize((v.startsWith(ROOT) ? v.slice(ROOT.length) : inDir(base, v)).replace(/\\/g, "/"));
};

/** A file's project file: null when none is found, undefined when a nearer one may exist unread. */
const projectFile = (path: string, ctx: ModuleContext): string | null | undefined => {
    const nearest = firstExisting(projectCandidates(path), ctx);
    if (!nearest) return null;
    return nearest.exists ? nearest.path : undefined;
};

/** The nearest `Directory.Build.<ext>` at or above a folder, in either spelling (a Windows build finds `Directory.build.*` too); where one not read yet may be nearer, those spellings (`unread`). */
const directoryBuild = (dir: string, ext: string, ctx: ModuleContext): { file?: string; unread: string[] } =>
    firstResult(foldersUp(dir), (d) => {
        const names = [`Directory.Build.${ext}`, `Directory.build.${ext}`].map((n) => inDir(d, n));
        const known = names.map((c) => ctx.exists(c));
        const file = names.find((_, i) => known[i] === true);
        if (file) return { file, unread: [] };
        const unread = names.filter((_, i) => known[i] === undefined);
        return unread.length > 0 ? { unread } : null;
    }) ?? { unread: [] };

const SDK_STYLE = /<Project\b[^>]*\bSdk\s*=|<Sdk\b[^>]*\bName\s*=|<Import\b[^>]*\bSdk\s*=/i;

const DEFAULT_ITEMS_OFF = /<EnableDefault(Compile)?Items\b[^>]*>\s*false\s*</i;

const importsOf = (xml: string): string[] =>
    [...xml.matchAll(/<Import\b[^>]*>/gi)].flatMap((m) => {
        const project = attr(m[0], "Project");
        return project === null || attr(m[0], "Sdk") !== null || /Sdk\.(props|targets)$/i.test(project) ? [] : [project];
    });

const removalsOf = (xml: string): string[] =>
    [
        ...[...xml.matchAll(/<Compile\b[^>]*>/gi)].flatMap((m) => ["Remove", "Exclude"].flatMap((a) => (attr(m[0], a) ?? "").split(";"))),
        ...[...xml.matchAll(/<(DefaultItemExcludes(?:InProjectFolder)?)\b[^>]*>([^<]*)</gi)].flatMap((m) => m[2].split(";").filter((p) => !new RegExp(`^\\s*\\$\\(${m[1]}\\)\\s*$`, "i").test(p))),
    ].filter((p) => p.trim() !== "");

const FILES_CAP = 40;

type FileRead = { removals: RegExp[]; unknown: boolean };

/** `reads[i]` is what `files[i]` said; `texts` have their comments taken out. */
type Reading = { files: readonly string[]; reads: readonly FileRead[]; texts: readonly string[] };

const readOn = (r: Reading, dir: string, ctx: ModuleContext, want: string[]): Reading => {
    const i = r.reads.length;
    if (i >= r.files.length || i >= FILES_CAP) return r;
    const f = r.files[i];
    const raw = ctx.text(f);
    if (raw === undefined && ctx.exists(f) !== false) want.push(f);
    if (raw === undefined) return readOn({ ...r, reads: [...r.reads, { removals: [], unknown: true }] }, dir, ctx, want);
    const xml = raw.replace(/<!--[\s\S]*?-->/g, "");
    const texts = [...r.texts, xml];
    const props = plainProperties(texts);
    const at = (value: string, base: string) => pathOf(value, f, dir, base, props, ctx, want);
    const imported = importsOf(xml).map((project) => at(project, dirOf(f)));
    const removed = removalsOf(xml).map((pattern) => at(pattern, dir));
    const read = { removals: removed.filter(isNotNil).map(globRe), unknown: (i === 0 && !SDK_STYLE.test(xml)) || imported.includes(null) || removed.includes(null) || DEFAULT_ITEMS_OFF.test(xml) };
    const files = [...r.files, ...uniq(imported.filter(isNotNil)).filter((p) => !r.files.includes(p))];
    return readOn({ files, reads: [...r.reads, read], texts }, dir, ctx, want);
};

/** Null when no project file is found; otherwise as far as the reads went. */
export const projectOf = (path: string, ctx: ModuleContext): Project | null => {
    const file = projectFile(path, ctx);
    if (file === undefined) return { dir: "", want: [], unknown: true, removals: [] };
    if (file === null) return null;
    const dir = dirOf(file);
    const builds = ["props", "targets"].map((ext) => directoryBuild(dir, ext, ctx));
    const want = builds.flatMap((b) => b.unread);
    const { reads } = readOn({ files: [file, ...builds.flatMap((b) => (b.file ? [b.file] : []))], reads: [], texts: [] }, dir, ctx, want);
    // The SDK's default excludes: the output folders and any folder whose name starts with a dot.
    const sdkExcludes = ["bin/**", "obj/**", "**/.*/**"].map((p) => globRe(inDir(dir, p)));
    return {
        dir,
        want: uniq(want),
        unknown: builds.some((b) => b.unread.length > 0) || reads.some((r) => r.unknown),
        removals: [...sdkExcludes, ...reads.flatMap((r) => r.removals)],
    };
};

export const compiled = (path: string, ctx: ModuleContext): boolean => {
    const p = projectOf(path, ctx);
    return !!p && !p.unknown && !p.removals.some((r) => r.test(path));
};
