/**
 * The changed files, what each linker reads beside them, and their direct imports (Python: one hop more). Nothing
 * further: a module not read makes no link.
 */

import { groupBy, mapValues, range, sortBy, sumBy, uniq } from "../../vendor/es-toolkit.ts";
import type { PrFile } from "../github/github.ts";
import { LINKERS } from "./linkers.ts";
import type { Facts, OwnLinker, OwnSession } from "../engine/pack.ts";
import { languageOf, roleOf } from "../registry/language.ts";
import { READ } from "../board/limits.ts";
import { linkerOf, rulesLinkerOf } from "./linking.ts";
import { DONE, eachInTurn, ok, type Result } from "../core/result.ts";
import { createBudget, createMarkers, createModuleReads, readImports, readWanted } from "./sources/imports.ts";
import { createStore, usable, type Parse, type ParserUnavailable, type Read, type Store } from "./sources/store.ts";

export { usable, type Parse, type ParserUnavailable, type Read };

export type Sources = {
    /** Every text read but tsconfig's. */
    texts: Map<string, string>;
    /** Changed files first. */
    facts: Map<string, Facts>;
    /** A file too long to take exists too; undefined when never asked. */
    exists: (path: string) => boolean | undefined;
    sessions: ReadonlyMap<OwnLinker, OwnSession>;
};

const topDir = (path: string) => (path.includes("/") ? path.split("/")[0] : "");

// The largest changes in the PR's main languages, each top-level directory in turn; the files keep GitHub's order.
const pickFiles = (files: readonly PrFile[], max: number): PrFile[] => {
    if (files.length <= max) return [...files];
    const size = (f: PrFile) => f.additions + f.deletions;
    const total = sumBy(files, size);
    const byLanguage = mapValues(
        groupBy(files, (f) => languageOf(f.path)),
        (fs) => sumBy(fs, size)
    );
    const main = files.filter((f) => byLanguage[languageOf(f.path)] >= total / 10);
    const byDir = groupBy(main, (f) => topDir(f.path));
    const queues = sortBy(
        uniq(main.map((f) => topDir(f.path))).map((dir) => byDir[dir]),
        [(q) => -sumBy(q, size)]
    ).map((q) => sortBy(q, [(f) => -size(f)]));
    const turns = range(Math.max(0, ...queues.map((q) => q.length))).flatMap((turn) => queues.flatMap((q) => (turn < q.length ? [q[turn]] : [])));
    const picked = new Set(turns.slice(0, max));
    return files.filter((f) => picked.has(f));
};

/**
 * Code no parser reads is read for its diff, so one with no patch is left out unless added whole. A private PR's token
 * has only so many requests (`allowed`): the changed files take half, code first, and what they import the rest.
 * `short` counts the files left for want of requests.
 */
export const changedSources = (files: readonly PrFile[], allowed = Infinity): { read: PrFile[]; left: number; short: number } => {
    const room = Math.floor(allowed / 2);
    const live = files.filter((f) => f.status !== "removed");
    const code = live.filter((f) => roleOf(f.path) === "code" && languageOf(f.path) !== "text" && (linkerOf(f.path) !== undefined || f.patch !== undefined || f.status === "added"));
    const tests = live.filter((f) => roleOf(f.path) === "test" && linkerOf(f.path) !== undefined && !linkerOf(f.path)?.local);
    const codeRead = pickFiles(code, Math.min(READ.code, room));
    const read = [...codeRead, ...pickFiles(tests, Math.min(READ.tests, room - codeRead.length))];
    const capped = Math.min(code.length, READ.code) + Math.min(tests.length, READ.tests);
    return { read, left: code.length + tests.length - read.length, short: capped - read.length };
};

// Each own linker's session starts before the reads; what the sessions ask for next (the typings the configs name) comes after.
const readChanged = async ({ once, texts, take, inOrder }: Store, sessions: ReadonlyMap<OwnLinker, OwnSession>, changed: readonly PrFile[], parsedChanged: readonly string[]) => {
    sessions.forEach((session, l) => session.start?.(parsedChanged.filter((path) => linkerOf(path) === l)));
    const took = await inOrder(changed.map((f) => f.path), take);
    if (!took.ok) return took;
    return eachInTurn(sessions.values(), async (session) => eachInTurn((await session.more?.()) ?? [], async (path) => (texts.has(path) ? DONE : take(path, await once(path)))));
};

// Of each list of candidates, the first that answers: the go.mod above a Go file.
const readBeside = async ({ once, texts }: Store, parsedChanged: readonly string[]) => {
    const firstText = async (candidates: readonly string[]): Promise<[string, string] | null> => {
        for (const c of candidates) {
            const text = await once(c);
            if (text !== null) return [c, text];
        }
        return null;
    };
    const beside = await Promise.all(
        parsedChanged.map(async (path) => {
            const got: [string, string][] = [];
            for (const list of rulesLinkerOf(path)?.configFiles?.(path) ?? []) {
                const hit = await firstText(list);
                if (hit) got.push(hit);
            }
            return got;
        })
    );
    beside.flat().forEach(([path, text]) => texts.set(path, text));
};

// Undefined for a path never asked.
const existsAt = (files: readonly PrFile[], { texts, found }: Store) => {
    const renamedAway = (f: PrFile): [string, boolean][] => (f.previousPath && f.previousPath !== f.path ? [[f.previousPath, false]] : []);
    const there = new Map(files.flatMap((f): [string, boolean][] => [[f.path, f.status !== "removed"], ...renamedAway(f)]));
    return (path: string): boolean | undefined => (texts.has(path) || found.get(path) === true ? true : (there.get(path) ?? found.get(path)));
};

export const readSources = async (files: readonly PrFile[], read: Read, parse: Parse, allowed = Infinity): Promise<Result<Sources, ParserUnavailable>> => {
    const store = createStore(read, parse);
    // Each own linker's reading of the PR, started before anything is read.
    const sessions = new Map(LINKERS.flatMap((l) => (l.kind === "own" ? [[l, l.session(store.once)] as const] : [])));
    const changed = changedSources(files, allowed).read;
    const parsedChanged = changed.flatMap((f) => (linkerOf(f.path) !== undefined ? [f.path] : []));
    const took = await readChanged(store, sessions, changed, parsedChanged);
    if (!took.ok) return took;
    await readBeside(store, parsedChanged);
    const markers = createMarkers(store);
    await markers.readMarkers(parsedChanged);
    // Read before any import: a candidate already here answers without a request.
    const known = new Set(store.texts.keys());
    for (const session of sessions.values()) await session.settle?.();
    const reads = createModuleReads(store, known, files);
    const budget = createBudget(store, markers.onlyMarkers, allowed);
    const imported = await readImports(store, sessions, parsedChanged, reads, markers, budget);
    if (!imported.ok) return imported;
    const exists = existsAt(files, store);
    const wanted = await readWanted(store, budget, new Set(changed.map((f) => f.path)), exists);
    return wanted.ok ? ok({ texts: store.texts, facts: store.facts, exists, sessions }) : wanted;
};
