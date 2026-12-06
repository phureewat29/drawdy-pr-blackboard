/** The packs' test harness: a test's files parsed and resolved as a board reads them, given back as text. */

import type { PrFile } from "../lib/github/github.ts";
import { cardNameOf } from "../lib/engine/naming.ts";
import type { Ref, Unit } from "../lib/engine/pack.ts";
import { resolveAll, resolveRules } from "../lib/pipeline/linking.ts";
import { getOrThrow } from "../lib/core/maps.ts";
import { isRulesFile, type RulesFile } from "../lib/engine/rule-table.ts";
import { readSources } from "../lib/pipeline/sources.ts";
import { invariant } from "../vendor/es-toolkit.ts";
import { testFacts, testParse } from "./parser.ts";
import { valueOf } from "./result.ts";

export type Files = Readonly<Record<string, string>>;

/**
 * How a test's files are read: which are parsed (every one by default), what
 * the reads found to exist (true, a 404 false, never asked undefined; by
 * default the files given are all there is, any other path a 404), and every
 * path read (by default the files given).
 */
export type Reading = { only?: (path: string) => boolean; exists?: (path: string) => boolean | undefined; paths?: readonly string[] };

/** One resolved reference to one unit it names, with that unit's card, and the card of the unit that stands for it (`alt`) where there is one. */
type Link = Pick<Ref, "path" | "line" | "ref"> & { unit: Unit; card: string; alt?: string };

/** A file as its rule table reads it; one no rule table reads fails the test. */
export const index = async (path: string, text: string): Promise<RulesFile> => {
    const f = await testFacts(path, text);
    invariant(f && isRulesFile(f), `${path} wasn't read by a rule table`);
    return f;
};

/** Each unit as `card docLine-endLine`: its card, from its first comment to its last line. */
export const units = (f: RulesFile): string[] => f.units.map((u) => `${getOrThrow(f.cardNames, u.id)} ${u.docLine}-${u.endLine}`);

/** The files a rule table reads, in the order given. */
export const parse = async (files: Files, only: (path: string) => boolean = () => true): Promise<RulesFile[]> => {
    const parsed: RulesFile[] = [];
    for (const [path, text] of Object.entries(files)) {
        const f = only(path) ? await testFacts(path, text) : null;
        if (f && isRulesFile(f)) parsed.push(f);
    }
    return parsed;
};

/** Every reference the files make that resolves, one link for each unit it names. */
export const resolve = async (files: Files, { only, exists = (path) => path in files, paths = Object.keys(files) }: Reading = {}): Promise<Link[]> => {
    const parsed = await parse(files, only);
    const cards = new Map(parsed.flatMap((f) => [...f.cardNames]));
    const refs = resolveRules({ files: parsed, text: (path) => files[path], exists, paths });
    return refs.flatMap((r) => r.units.map((unit) => ({ path: r.path, line: r.line, ref: r.ref, unit, card: getOrThrow(cards, unit.id), ...(r.alt ? { alt: getOrThrow(cards, r.alt.id) } : {}) })));
};

/** Every reference that resolves, as `path:line ref card`. */
export const links = async (files: Files, reading?: Reading): Promise<string[]> => (await resolve(files, reading)).map((l) => `${l.path}:${l.line} ${l.ref} ${l.card}`);

/** Every reference that resolves, as `path:line ref path:line` of the declaration it names, where card names alone would be alike. */
export const targets = async (files: Files, reading?: Reading): Promise<string[]> => (await resolve(files, reading)).map((l) => `${l.path}:${l.line} ${l.ref} ${l.unit.path}:${l.unit.nameLine}`);

/**
 * Any pack's links, as a board finds them: the PR adds the files `changed` names (every file by default), the read
 * tier reads them and what they lead to from the files given, and every linker links what was read. Each link is
 * `path:line ref card`, one for each unit a reference names.
 */
export const boardLinks = async (files: Files, changed: readonly string[] = Object.keys(files)): Promise<string[]> => {
    const added = changed.map((path): PrFile => ({ path, status: "added", additions: 1, deletions: 0 }));
    const sources = await valueOf(readSources(added, async (path) => files[path] ?? null, testParse));
    const cards = new Map([...sources.facts.values()].flatMap((f) => [...(f.cardNames ?? [])]));
    const refs = resolveAll({ owner: "o", name: "r", number: 1 }, new Set(changed), sources);
    return refs.flatMap((r) => r.units.map((u) => `${r.path}:${r.line} ${r.ref} ${cards.get(u.id) ?? cardNameOf(u)}`));
};
