import { firstResult } from "../../../core/lists.ts";
import { getOrMake } from "../../../core/maps.ts";
import type { FileFacts } from "../facts/file-facts.ts";
import type { LinkerConfig, Target } from "./context.ts";
import { implementations, moduleCandidates, typeSources } from "./paths.ts";
import { external, namespace, unknown, type Val } from "./values.ts";

export const createModules = (byPath: ReadonlyMap<string, FileFacts>, config: LinkerConfig) => {
    const resolved = new Map<string, Target>();
    /** A file not read is a package (bare) or missing, and names nothing. */
    const resolveModule = (from: string, spec: string): Target =>
        getOrMake(resolved, `${from}\0${spec}`, () => {
            const { candidates, bare } = moduleCandidates(from, spec, config.paths(from));
            const found = firstFound(from, spec, candidates);
            const path = pathOf(found, bare, spec);
            return path && byPath.has(path) ? { path } : { external: bare && found === null };
        });

    /** The path an import names: the file found; the builtin rule's only for a bare import no candidate stands for. */
    const pathOf = (found: string | null | undefined, bare: boolean, spec: string): string | null => {
        if (typeof found === "string") return found;
        return found === null && bare ? config.builtin(spec) : null;
    };

    /** The first candidate the read tier found, parsed or not, when it followed the import; else the first parsed once every candidate before it is known missing. */
    const firstFound = (from: string, spec: string, candidates: readonly string[]): string | null | undefined => {
        const answer = config.answered?.(from, spec);
        if (answer !== undefined) return answer;
        const listed = firstThere(candidates);
        // `./x.js` never asked for: TypeScript takes x.ts first for it, so one parsed is proven all the same.
        const sources = listed === undefined ? typeSources(candidates[0] ?? "") : [];
        const found = sources.length > 0 ? firstThere(sources) : listed;
        // A declaration file stands for the JavaScript beside it, the code that runs.
        return typeof found === "string" ? firstThere([...implementations(found), found]) : found;
    };

    /** The first path parsed, those before it all known missing (any, without `exists`); null when none is, undefined when one there or never asked stands in the way. */
    const firstThere = (paths: readonly string[]): string | null | undefined => {
        const hit = firstResult(paths, (p): { path: string | undefined } | undefined => {
            if (byPath.has(p)) return { path: p };
            const there = config.exists?.(p);
            return config.exists && there !== false ? { path: there ? p : undefined } : undefined;
        });
        return hit ? hit.path : null;
    };

    const typeImport = (from: string, spec: string): Val => {
        const { candidates, bare } = moduleCandidates(from, spec, config.paths(from));
        const path = firstThere(candidates);
        if (typeof path === "string" && byPath.has(path)) return namespace(path);
        return bare && path === null ? external(`package '${spec}'`) : unknown(`unread module '${spec}'`);
    };

    return { resolveModule, typeImport };
};
