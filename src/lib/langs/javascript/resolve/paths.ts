import { sortBy, uniq } from "../../../../vendor/es-toolkit.ts";
import { dirOf, inDir, normalize } from "../../../core/paths.ts";

/** A tsconfig `paths` entry: a pattern with at most one `*`, and the targets it maps to. */
export type PathMapping = { pattern: string; targets: string[] };

const CODE_EXT = [".ts", ".tsx", ".d.ts", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const JS_EXT = /\.(js|jsx|mjs|cjs)$/;
/** Components are imported by their whole name: `./Button.vue`. */
const COMPONENT_EXT = /\.(vue|svelte)$/;

/** A path written relative to a folder, `.` and `..` folded; null above the repository's root, where none of its files is. */
export const joinPath = (dir: string, rel: string): string | null => normalize(inDir(dir, rel));

const candidateFiles = (base: string): string[] => {
    const stem = JS_EXT.test(base) ? base.replace(JS_EXT, "") : null;
    return uniq([
        ...(CODE_EXT.some((e) => base.endsWith(e)) || COMPONENT_EXT.test(base) ? [base] : []),
        ...(stem === null ? [] : [".ts", ".tsx", ".mts", ".cts", ".d.ts"].map((e) => stem + e)),
        ...CODE_EXT.map((e) => base + e),
        ...CODE_EXT.map((e) => `${base}/index${e}`),
    ]);
};

const swapExtension = (path: string, re: RegExp, table: ReadonlyMap<string, readonly string[]>): string[] => {
    const m = re.exec(path);
    return m ? (table.get(m[1]) ?? []).map((ext) => path.slice(0, m.index) + ext) : [];
};

/** The JavaScript a declaration file stands for, in the order asked for: `x.d.mts`, `x.d.cts`, `x.d.ts`. */
const IMPLEMENTATIONS: ReadonlyMap<string, readonly string[]> = new Map([
    ["m", [".mjs"]],
    ["c", [".cjs"]],
    ["", [".js", ".mjs", ".cjs", ".jsx"]],
]);
export const implementations = (path: string): string[] => swapExtension(path, /\.d\.([mc]?)ts$/, IMPLEMENTATIONS);

/** The TypeScript files TypeScript tries for a JavaScript path, in its order. */
const TYPE_SOURCES: ReadonlyMap<string, readonly string[]> = new Map([
    ["js", [".ts", ".tsx", ".d.ts"]],
    ["mjs", [".mts", ".d.mts"]],
    ["cjs", [".cts", ".d.cts"]],
    ["jsx", [".tsx", ".d.ts"]],
]);
export const typeSources = (path: string): string[] => swapExtension(path, /\.(js|mjs|cjs|jsx)$/, TYPE_SOURCES);

const starMatch = (spec: string, pattern: string): string | null => {
    const star = pattern.indexOf("*");
    if (star < 0) return spec === pattern ? "" : null;
    const [prefix, suffix] = [pattern.slice(0, star), pattern.slice(star + 1)];
    return spec.startsWith(prefix) && spec.endsWith(suffix) && spec.length >= pattern.length - 1 ? spec.slice(star, spec.length - suffix.length) : null;
};

/** In the order TypeScript and bundlers try them; a bare specifier tries the tsconfig `paths`, the most specific pattern first. */
export const moduleCandidates = (from: string, spec: string, paths: readonly PathMapping[]): { candidates: string[]; bare: boolean } => {
    if (spec.startsWith("./") || spec.startsWith("../") || spec === "." || spec === "..") {
        const base = joinPath(dirOf(from), spec);
        return { candidates: base === null ? [] : candidateFiles(base), bare: false };
    }
    if (spec.startsWith("/")) return { candidates: candidateFiles(spec.slice(1)), bare: false };
    const out = sortBy(paths, [(m) => -m.pattern.replace("*", "").length]).flatMap((m) => {
        const rest = starMatch(spec, m.pattern);
        return rest === null ? [] : m.targets.flatMap((target) => candidateFiles(m.pattern.includes("*") ? target.replace("*", rest) : target));
    });
    return { candidates: uniq(out), bare: true };
};
