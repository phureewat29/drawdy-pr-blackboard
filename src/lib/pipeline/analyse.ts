/**
 * The one path from a PR's files to its board, for the parser worker, the tests and the score gate alike. This module,
 * not the board, reaches the linkers.
 */

import type { PrFile, PrInfo } from "../github/github.ts";
import { buildReview, type Built } from "../board/review/build.ts";
import { ok, type Result } from "../core/result.ts";
import { resolveAll, linkerOf } from "./linking.ts";
import { readSources, type Parse, type ParserUnavailable, type Read } from "./sources.ts";

export const analyse = async (pr: PrInfo, files: readonly PrFile[], read: Read, parse: Parse, allowed = Infinity): Promise<Result<Built, ParserUnavailable>> => {
    const sources = await readSources(files, read, parse, allowed);
    if (!sources.ok) return sources;
    const { texts, facts } = sources.value;
    const changed = new Set(files.filter((f) => f.status !== "removed").map((f) => f.path));
    const refs = resolveAll(pr.ref, changed, sources.value);
    const cardNames = new Map([...facts.values()].flatMap((f) => (f.cardNames ? [...f.cardNames] : [])));
    return ok(buildReview(pr, files, { texts, facts, refs, cardNames, isImport: (path) => linkerOf(path)?.isImport }));
};
