import { inDir, normalize } from "../../../core/paths.ts";
import { escapeRegExp } from "../../../../vendor/es-toolkit.ts";

/**
 * A C file a build file names, as written, from the build file's folder, and whether only some builds take it (a
 * conditional's branch, a generator expression, a function's body); `match` where the name is computed or a glob
 * (`tls_$(TLS).c`, `src/*.c`, a folder `add_subdirectory(${TLS})` names): every file it may name.
 */
export type Source = { name: string; from: string; conditional: boolean; match?: RegExp };

/** A program or library: the sources it names, the targets it links in every build (`uses`), and those it links in some (`branch`). */
export type Target = { name: string; file: string; sources: Source[]; uses: string[]; branch: string[] };

/** What one line or command gives a target: a file's pieces of one name join into its target. */
export const targetPiece = (name: string, file: string, given: Partial<Pick<Target, "sources" | "uses" | "branch">> = {}): Target => ({ name, file, sources: [], uses: [], branch: [], ...given });

/** The files a computed or globbed name may be, as a pattern over the repository's paths: each variable or `*` one folder's part, `**` any. */
export const patternOf = (name: string, from: string): RegExp | undefined => {
    const parts = inDir(from, name)
        .split("/")
        .filter((seg) => seg !== "" && seg !== ".")
        .reduce<readonly string[]>((out, seg) => {
            const last = out.at(-1);
            // `..` after a computed folder stays: the folder it climbs from is unknown.
            if (seg === ".." && last !== undefined && !last.includes("[^/]")) return out.slice(0, -1);
            return [...out, seg === "**" ? ".*" : segmentPattern(seg)];
        }, []);
    return parts.length > 0 ? new RegExp(`^${parts.join("/")}$`) : undefined;
};

const wildcard = (part: string): string => (part === "?" ? "[^/]" : "[^/]*");

const segmentPattern = (seg: string): string =>
    seg
        .split(/(\$\([^)]*\)|\$\{[^}]*\}|@\w+@|\*|\?)/)
        .map((part, i) => (i % 2 === 1 ? wildcard(part) : escapeRegExp(part)))
        .join("");

const SOURCE_NAME = String.raw`[\w./\${}()@+-]*[\w)}@]\.(?:c|o|lo|obj)`;
const SOURCE_NAMES = new RegExp(`${SOURCE_NAME}(?![\\w.+])`, "g");
const ONLY_SOURCE_NAME = new RegExp(`^${SOURCE_NAME}$`);

/** The C files a text names, an object (`.o`, `.lo`, `.obj`) standing for its source; one computed with a variable (`tls_$(TLS).c`) is a variant only some builds take. */
export const sourcesIn = (text: string, from: string, conditional: boolean): Source[] =>
    [...text.matchAll(SOURCE_NAMES)].map((m) => {
        const name = m[0].replace(/\.(?:o|lo|obj)$/, ".c");
        const computed = /\$[({]|@\w+@/.test(name);
        return { name, from, conditional: conditional || computed, match: computed ? patternOf(name, from) : undefined };
    });

/** A default the user may change (a CMake cache variable's, Make's `?=`) that lists C files alone: each is a variant, as is every C file beside it. */
export const chosenIn = (text: string, from: string): Source[] => {
    const words = text.trim().split(/[\s;]+/);
    if (words[0] === "" || words.some((w) => !ONLY_SOURCE_NAME.test(w))) return [];
    return sourcesIn(text, from, true).flatMap((s) => {
        const glob = `${s.name.slice(0, s.name.lastIndexOf("/") + 1)}*.c`;
        return [s, { name: glob, from, conditional: true, match: patternOf(glob, from) }];
    });
};

/**
 * Whether a source a build file names is the file at `path`: by its pattern where it has one; written from the build
 * file's folder; past a variable that places it, any file it may end; a bare name a build file above gives (Make's
 * VPATH), any file of the name under its folder.
 */
export const sourceNames = (s: Source, path: string): boolean => {
    if (s.match) return s.match.test(path);
    const cut = Math.max(s.name.lastIndexOf(")"), s.name.lastIndexOf("}"), s.name.lastIndexOf("@"));
    if (cut >= 0) {
        const rest = s.name.slice(cut + 1).replace(/^\//, "");
        return rest !== "" && (path === rest || path.endsWith(`/${rest}`));
    }
    if (normalize(inDir(s.from, s.name)) === path) return true;
    return !s.name.includes("/") && path.endsWith(`/${s.name}`) && (s.from === "" || path.startsWith(`${s.from}/`));
};
