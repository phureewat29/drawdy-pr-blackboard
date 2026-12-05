import { dirOf, foldersUp } from "../../../core/paths.ts";
import { createCommands, outputsOf } from "./cmake/commands.ts";
import { commandsOf } from "./cmake/syntax.ts";
import { createTargets } from "./cmake/targets.ts";
import { createExpander, variablesOf } from "./cmake/variables.ts";
import { type CMakeVars, depthsAfter, type FileBuild, finish, INCLUDE_ROUNDS, joinParts, type Part, readingOf, relativeTo } from "./file-build.ts";
import { chosenIn, sourcesIn } from "./sources.ts";

/** Commands that open and close a block: what a command inside one sets holds for some builds only. */
const OPENS_BLOCK = /^(?:if|foreach|while|function|macro|block)$/;
const CLOSES_BLOCK = /^end(?:if|foreach|while|function|macro|block)$/;
const NO_SOURCES = /^(?:if|elseif|while|message|option)$/;

/**
 * CMake's variables that place folders, as paths from the file's folder: the project's is the nearest above with a
 * `project()` call, the top one the outermost CMake file's. A build folder is read as the source folder it mirrors: in
 * a build in the source tree it is that folder, and out of it it holds only what the build writes, which no read finds
 * either way.
 */
const placesOf = (dir: string, body: string, textOf: (path: string) => string | undefined): Map<string, string> => {
    const depthOf = (d: string) => (d ? d.split("/").length : 0);
    const up = (d: string) => (d === dir ? "." : dir.split("/").slice(depthOf(d)).map(() => "..").join("/"));
    const lists = foldersUp(dir).flatMap((d): { dir: string; text: string }[] => {
        const text = d === dir ? body : textOf(d ? `${d}/CMakeLists.txt` : "CMakeLists.txt");
        return text === undefined ? [] : [{ dir: d, text }];
    });
    const project = lists.find((l) => /\bproject\s*\(/i.test(l.text))?.dir;
    const top = up(lists[lists.length - 1].dir);
    const projectDirs: [string, string][] = project === undefined ? [] : [["PROJECT_SOURCE_DIR", up(project)], ["PROJECT_BINARY_DIR", up(project)]];
    return new Map([["CMAKE_CURRENT_SOURCE_DIR", "."], ["CMAKE_CURRENT_LIST_DIR", "."], ["CMAKE_CURRENT_BINARY_DIR", "."], ["CMAKE_SOURCE_DIR", top], ["CMAKE_BINARY_DIR", top], ...projectDirs]);
};

const readCMake = (path: string, text: string, textOf: (path: string) => string | undefined, outer: CMakeVars): FileBuild => {
    const r = readingOf(path, text);
    const { dir, body, bound } = r;
    const commands = commandsOf(body);
    const variables = variablesOf(commands, outer);
    const x = createExpander(placesOf(dir, body, textOf), variables, bound);
    const targets = createTargets(r, x, variables.globs);
    const readers = createCommands(r, x, targets);
    const depths = depthsAfter(
        commands.map((c) => c.name),
        OPENS_BLOCK,
        CLOSES_BLOCK
    );
    const written = commands.flatMap(({ name, args }, i): Part[] => {
        const branch = depths[i] > 0;
        const named = NO_SOURCES.test(name) ? [] : args.filter((a) => !a.includes("\n")).flatMap((a) => sourcesIn(x.located(a), dir, branch || a.includes("$<")));
        const cache = args.indexOf("CACHE");
        const chosen = name === "set" && cache >= 0 && args[cache + 1] !== "INTERNAL" ? chosenIn(args.slice(1, cache).map(x.located).join(" "), dir) : [];
        return [{ sources: [...named, ...chosen] }, ...(readers.get(name)?.(args, name, branch) ?? [])];
    });
    // A glob a filter narrows later: only some builds take each file it matches.
    const globbed = [...variables.globs].flatMap(([v, patterns]) => patterns.map((p) => targets.globbed(p, variables.narrowed.has(v))));
    const generated = commands.flatMap((c) => outputsOf(c).flatMap((out) => sourcesIn(x.located(out), dir, false)));
    const build = joinParts([{ moduleDirs: outer.moduleDirs }, ...written, { sources: globbed }]);
    return finish({ ...build, cmake: { vars: variables.vars, unknown: variables.unknown, found: variables.found, moduleDirs: build.moduleDirs } }, bound, generated);
};

/**
 * A CMake file read with each file it includes after it, and their variables (`outer`: those of the CMake files above),
 * until nothing new turns up, for INCLUDE_ROUNDS rounds.
 */
export const readCMakeWithIncludes = (path: string, text: string, textOf: (path: string) => string | undefined, outer: CMakeVars, read: (path: string) => string | null | undefined): FileBuild => {
    const dir = dirOf(path);
    const seen = new Set([path]);
    const included = (inc: string): string[] => {
        if (seen.has(inc)) return [];
        seen.add(inc);
        const it = read(inc);
        return typeof it === "string" ? [it.replace(/\$\{CMAKE_CURRENT_LIST_DIR\}/g, relativeTo(dir, dirOf(inc)))] : [];
    };
    const withIncludes = (body: string, round: number): FileBuild => {
        const build = readCMake(path, body, textOf, outer);
        const next = [...build.includes, ...build.modules.flatMap((m) => build.moduleDirs.map((md) => `${md}/${m}.cmake`))].filter((inc) => !seen.has(inc));
        if (next.length === 0) return build;
        if (round === INCLUDE_ROUNDS) return { ...build, openDefines: true };
        const texts = next.flatMap(included);
        return texts.length === 0 ? build : withIncludes(`${body}${texts.map((t) => `\n${t}`).join("")}`, round + 1);
    };
    return withIncludes(text, 0);
};
