import { givenTo, type Part, type Reading } from "../file-build.ts";
import { patternOf, sourcesIn, targetPiece, type Source, type Target } from "../sources.ts";
import { CMAKE_WORDS, passesOn, plain, scoped } from "./syntax.ts";
import { listItems, type Expander } from "./variables.ts";

/** Words of `add_library()` and `add_executable()` before their sources. */
const TARGET_WORDS = new Set(["STATIC", "SHARED", "MODULE", "OBJECT", "INTERFACE", "UNKNOWN", "IMPORTED", "GLOBAL", "ALIAS", "EXCLUDE_FROM_ALL", "WIN32", "MACOSX_BUNDLE"]);
/** `target_sources()`'s words among its files. */
const SOURCES_WORDS = /^(?:PUBLIC|PRIVATE|INTERFACE|FILE_SET|TYPE|BASE_DIRS|FILES|HEADERS|CXX_MODULES)$/;

export type Targets = ReturnType<typeof createTargets>;

/** The targets a CMake file makes: their sources, what each links in every build and in some (`branch`: a command in a conditional's branch), and what it passes on to those that link it. `globs`: the files each variable's glob names. */
export const createTargets = ({ path, dir }: Pick<Reading, "path" | "dir">, x: Expander, globs: ReadonlyMap<string, string[]>) => {
    const globbed = (p: string, conditional: boolean): Source => ({ name: p, from: dir, conditional, match: patternOf(x.located(p), dir) });
    /** A target named, with the pieces its items give it: a glob's files, the sources each names, an object library's (`$<TARGET_OBJECTS:core>`: the target's as a link's are). */
    const piecesOf = (t: string, items: readonly string[], branch: boolean): Target[] => [
        targetPiece(t, path),
        ...items.flatMap((item) => {
            if (TARGET_WORDS.has(item) || CMAKE_WORDS.has(item)) return [];
            const glob = globs.get(/^\$\{(\w+)\}$/.exec(item)?.[1] ?? "");
            if (glob) return [targetPiece(t, path, { sources: glob.map((p) => globbed(p, false)) })];
            return (x.expand(item) ?? []).flatMap(listItems).map((y) => {
                const objects = /^\$<TARGET_OBJECTS:([^>]+)>$/.exec(y);
                if (!objects) return targetPiece(t, path, { sources: sourcesIn(y, dir, false) });
                return targetPiece(t, path, branch ? { branch: [objects[1]] } : { uses: [objects[1]] });
            });
        }),
    ];

    /** `add_library()` and `add_executable()`. */
    const add = (args: string[], name: string, branch: boolean): Part[] => {
        const t = x.oneValue(args[0] ?? "");
        // A library whose name a variable holds may be any linked name: an alias any, another any plain one (only an alias or an imported target is named with `::`); an imported one gives nothing of the build's own.
        if (t === null) return [{ unnamed: args.includes("ALIAS"), unnamedPlain: !args.includes("ALIAS") && !args.includes("IMPORTED") && name === "add_library" }];
        if (args.includes("IMPORTED")) return [{ imported: [t] }];
        if (args.includes("ALIAS")) return [{ aliases: [[t, x.expand(args[args.indexOf("ALIAS") + 1] ?? "") ?? []]] }];
        return [{ made: [t], targets: piecesOf(t, args.slice(1), branch) }];
    };
    const sources = (args: string[], _name: string, branch: boolean): Part[] => {
        const t = x.oneValue(args[0] ?? "");
        return t === null ? [] : [{ targets: piecesOf(t, args.slice(1).filter((a) => !SOURCES_WORDS.test(a)), branch) }];
    };
    /** `target_link_libraries()` and `link_libraries()`. */
    const links = (args: string[], name: string, branch: boolean): Part[] => {
        const global = name === "link_libraries";
        const t = global ? null : x.oneValue(args[0] ?? "");
        return (global ? plain(args) : scoped(args)).map((part): Part => {
            const items = part.items.flatMap((a) => x.linkValues(a));
            if (t === null) return { links: items, unnamed: items.length > 0 && !global && part.scope !== "plain" && passesOn(part.scope) };
            if (items.length === 0) return {};
            // What a target links in every build, and what in some (Windows' alone, as hiredis_ssl links hiredis).
            const piece = targetPiece(t, path, branch ? { branch: items } : { uses: items });
            return { links: items, targets: [piece], ...(passesOn(part.scope) ? givenTo(t, [{ links: items }]) : {}) };
        });
    };

    return { globbed, add, sources, links };
};
