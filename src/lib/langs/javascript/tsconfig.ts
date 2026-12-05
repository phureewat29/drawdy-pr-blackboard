import { attempt, memoize } from "../../../vendor/es-toolkit.ts";
import { getOrThrow } from "../../core/maps.ts";
import { dirOf, foldersUp, inDir } from "../../core/paths.ts";
import { joinPath, type PathMapping } from "./resolve/paths.ts";

/** A string, kept whole, or a comment, dropped: a line comment to the line's end, a block comment to its close or, unclosed, the text's end. */
const STRINGS_AND_COMMENTS = /("(?:[^"\\]|\\[\s\S])*")|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;

const parseJsonc = (text: string): unknown => JSON.parse(text.replace(STRINGS_AND_COMMENTS, (_, string?: string) => string ?? "").replace(/,(\s*[}\]])/g, "$1"));

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** `baseUrl` null above the repository's root; `pathsDir`, the directory `paths` are relative to. */
type Config = { dir: string; baseUrl?: string | null; paths?: Record<string, string[]>; pathsDir?: string };

/** The `paths` tsc keeps: the patterns whose targets are an array, with their string targets; none from a value of no object. */
const pathsOf = (value: unknown): Record<string, string[]> => {
    if (typeof value !== "object" || value === null) return {};
    return Object.fromEntries(Object.entries(value).flatMap(([pattern, targets]) => (Array.isArray(targets) ? [[pattern, targets.filter((t) => typeof t === "string")]] : [])));
};

/** A `baseUrl` joined to its config's directory; one that is no string tsc drops, and the inherited one with it. */
const baseUrlOf = (dir: string, value: unknown): string | null | undefined => (typeof value === "string" ? joinPath(dir, value) : undefined);

type OwnConfig = { dir: string; extends: string | null; options: Record<string, unknown> };

/** The config a relative `extends` names, `.json` optional; a package's config, or none, is null. */
const extendsPath = (dir: string, value: unknown): string | null => {
    if (typeof value !== "string" || !(value.startsWith("./") || value.startsWith("../"))) return null;
    return joinPath(dir, value.endsWith(".json") ? value : `${value}.json`);
};

/** A config's own options over those it extends: its own `paths`, even `null`, replace the inherited ones and are relative to it; inherited ones keep their own config's directory. */
const withBase = (own: OwnConfig, base: Config | null): Config => {
    const { dir, options } = own;
    const paths = options.paths !== undefined ? { paths: pathsOf(options.paths), pathsDir: dir } : base;
    return { dir, baseUrl: options.baseUrl !== undefined ? baseUrlOf(dir, options.baseUrl) : base?.baseUrl, paths: paths?.paths, pathsDir: paths?.pathsDir };
};

export const tsconfigs = (read: (path: string) => Promise<string | null>) => {
    /** Declaration files a config names one by one (`files`, or `include` entries without wildcards): global typings. */
    const typings = new Set<string>();
    // Only a file's own read is cached, never a merge: a cached merge would await itself round a cycle of `extends`.
    const ownConfig = memoize(
        async (path: string): Promise<OwnConfig | null> => {
            const text = await read(path);
            if (text === null) return null;
            const [error, json] = attempt((): unknown => parseJsonc(text));
            // A config that doesn't parse is none, and one above it answers; one of JSON that is no object (`null`, `5`, `[]`) tsc reads with no options.
            if (error !== null) return null;
            const dir = dirOf(path);
            if (!isObject(json)) return { dir, extends: null, options: {} };
            const named = [...(Array.isArray(json.files) ? json.files : []), ...(Array.isArray(json.include) ? json.include : [])];
            named
                .filter((e): e is string => typeof e === "string" && e.endsWith(".d.ts") && !/[*?]/.test(e))
                .map((entry) => joinPath(dir, entry))
                .filter((typing) => typing !== null)
                .forEach((typing) => typings.add(typing));
            return { dir, extends: extendsPath(dir, json.extends), options: isObject(json.compilerOptions) ? json.compilerOptions : {} };
        },
        { cache: new Map() },
    );
    /** `chain`: the configs that extend this one. Followed four deep; as tsc does, a chain stops where a config repeats. */
    const loadConfig = async (path: string, chain: readonly string[] = []): Promise<Config | null> => {
        const own = await ownConfig(path);
        if (!own) return null;
        const seen = [...chain, path];
        const base = own.extends !== null && chain.length < 4 && !seen.includes(own.extends) ? await loadConfig(own.extends, seen) : null;
        return withBase(own, base);
    };
    const byDir = new Map<string, Promise<PathMapping[]>>();
    const mappingsFor = memoize(
        async (dir: string): Promise<PathMapping[]> => {
            for (const name of ["tsconfig.json", "jsconfig.json"]) {
                const c = await loadConfig(inDir(dir, name));
                if (!c) continue;
                const root = c.baseUrl === null ? null : (c.baseUrl ?? c.pathsDir ?? c.dir);
                return Object.entries(c.paths ?? {}).map(([pattern, targets]) => ({ pattern, targets: root === null ? [] : targets.map((x) => joinPath(root, x)).filter((p) => p !== null) }));
            }
            return dir ? mappingsFor(dirOf(dir)) : [];
        },
        { cache: byDir },
    );
    /** Once the configs asked for have answered: a file's `paths`, those of the nearest directory asked about above it, with no new reads. */
    const settle = async (): Promise<(from: string) => readonly PathMapping[]> => {
        const mappings = new Map(await Promise.all([...byDir].map(async ([dir, m]) => [dir, await m] as const)));
        return (from) => {
            const asked = foldersUp(dirOf(from)).find((d) => mappings.has(d));
            return asked === undefined ? [] : getOrThrow(mappings, asked);
        };
    };
    return { typings, mappingsFor, settle };
};
