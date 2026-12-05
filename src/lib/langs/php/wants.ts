import type { RulesLinker } from "../../engine/pack.ts";
import { createProgram } from "./program.ts";
import { resolveAll } from "./resolver.ts";

/**
 * The files Composer would load for the classes a changed file's lookups need and no file read declares. Asked again
 * after each round of reads, so the classes further up follow as lookups reach them.
 */
export const phpWants: NonNullable<RulesLinker["wants"]> = (files, ctx, changed) => {
    const missing = new Set<string>();
    const p = createProgram(files, ctx, (path) => missing.add(path));
    files.filter((f) => changed(f.path)).forEach((f) => resolveAll(p, f));
    return [...missing];
};
