import { isRulesFile, type RulesFile, type RulesImport } from "../../engine/rule-table.ts";
import { memoize, range, uniq, uniqBy } from "../../../vendor/es-toolkit.ts";
import type { PrFile } from "../../github/github.ts";
import type { ModuleContext, ModuleTry, OwnLinker, OwnSession, RulesLinker } from "../../engine/pack.ts";
import { linkerOf, rulesLinkerOf } from "../linking.ts";
import { READ } from "../../board/limits.ts";
import { DONE, eachInTurn, type Result } from "../../core/result.ts";
import { usable, type ParserUnavailable, type Store } from "./store.ts";

// Live: it sees each path read after it is made.
const readSoFar = (texts: ReadonlyMap<string, string>): Iterable<string> => ({ [Symbol.iterator]: () => texts.keys() });

type Importing = RulesLinker & { moduleFiles: NonNullable<RulesLinker["moduleFiles"]> };

const follows = (rules: RulesLinker | undefined): rules is Importing => rules?.moduleFiles !== undefined;

const importingOf = (path: string): Importing | null => {
    const rules = rulesLinkerOf(path);
    return follows(rules) ? rules : null;
};

type Wanting = RulesLinker & { wants: NonNullable<RulesLinker["wants"]> };

const wants = (rules: RulesLinker | undefined): rules is Wanting => rules?.wants !== undefined;

type Markers = ReturnType<typeof createMarkers>;

type Marker = { path: string; text: string };

// Package markers (Python's `__init__.py`), read upward until one is missing: where a file's imports start.
export const createMarkers = ({ once, texts }: Store) => {
    // An import of a marker read only as a marker still parses it.
    const onlyMarkers = new Set<string>();
    const markersOf = memoize(async (path: string): Promise<Marker[]> => {
        const found: Marker[] = [];
        for (const m of rulesLinkerOf(path)?.packageMarkers?.(path) ?? []) {
            const text = await once(m);
            if (text === null) break;
            found.push({ path: m, text });
        }
        return found;
    });
    // Kept nearest first, whichever read answers first: each file's first marker, then each one's second.
    const readMarkers = async (paths: readonly string[]): Promise<void> => {
        const chains = await Promise.all(paths.map(markersOf));
        const nearestFirst = range(Math.max(0, ...chains.map((c) => c.length))).flatMap((k) => chains.flatMap((c) => c[k] ?? []));
        uniqBy(nearestFirst, (m) => m.path)
            .filter((m) => !texts.has(m.path))
            .forEach((m) => {
                texts.set(m.path, m.text);
                onlyMarkers.add(m.path);
            });
    };
    return { readMarkers, onlyMarkers };
};

type ModuleReads = ReturnType<typeof createModuleReads>;

// `known`, what was read before any import, answers without a request.
export const createModuleReads = ({ once, texts }: Store, known: ReadonlySet<string>, files: readonly PrFile[]) => {
    // A path already read counts only once those before it are missing.
    const firstExisting = async (paths: readonly string[]): Promise<string | null> => {
        for (const p of paths) if (known.has(p) || (await once(p)) !== null) return p;
        return null;
    };

    const there = new Set([...files.map((f) => f.path), ...texts.keys()]);
    // Held still while lookups run beside the reads, so no answer depends on which read settled first.
    const contextNow = (): ModuleContext => {
        const read = new Map(texts);
        return { known: there, text: (path) => read.get(path), exists: (path) => there.has(path) || read.has(path), paths: [...read.keys()] };
    };

    const moduleAnswers = async (rules: Importing, from: string, spec: string, level: number, context: ModuleContext): Promise<string[]> => {
        const tries: readonly ModuleTry[] = rules.moduleTries?.(from, spec, level, context) ?? rules.moduleFiles(from, spec, level, context).map((c) => ({ files: [c] }));
        const out: string[] = [];
        for (const t of tries) {
            if (t.first && (await firstExisting(t.first)) === null) continue;
            const file = await firstExisting(t.files);
            if (file) out.push(file);
        }
        return out;
    };

    const importedFiles = async (f: RulesFile, rules: Importing, context: ModuleContext): Promise<string[]> => {
        const answers = await Promise.all(
            f.imports.map(async (i) => {
                if (i.unproven) return [];
                const mods = await moduleAnswers(rules, f.path, i.spec, i.level, context);
                if (i.name === null || i.name === "*" || !mods.some((m) => rules.isPackage?.(m))) return mods;
                // `from a import b` may name a submodule of the package a.
                return [...mods, ...(await moduleAnswers(rules, f.path, i.spec ? `${i.spec}.${i.name}` : i.name, i.level, context))];
            })
        );
        return answers.flat();
    };

    return { firstExisting, contextNow, moduleAnswers, importedFiles };
};

type Budget = ReturnType<typeof createBudget>;

// A file read only as a package marker is still to take. Once the open's requests (`allowed`, a miss included) are spent,
// no file is taken: lookups under way still finish.
export const createBudget = ({ once, texts, take, requests }: Store, onlyMarkers: ReadonlySet<string>, allowed: number) => {
    const taken = new Set([...texts.keys()].filter((p) => !onlyMarkers.has(p)));
    const before = taken.size;
    const spent = () => taken.size - before >= READ.imports || requests() >= allowed;
    const room = (path: string) => !taken.has(path) && !spent();
    const takeImported = async (path: string, text: string | null): Promise<Result<void, ParserUnavailable>> => {
        if (!room(path) || !usable(text)) return DONE;
        taken.add(path);
        return take(path, text);
    };
    // Target by target, in order.
    const takeAll = (targets: readonly Promise<string | string[] | null>[]) =>
        eachInTurn(targets, async (target) => eachInTurn([(await target) ?? []].flat(), async (path) => (room(path) ? takeImported(path, await once(path)) : DONE)));
    return { takeImported, takeAll, spent };
};

/**
 * In the order written, then one more hop, for a name a module read imports from another. The changed files' markers
 * are read before this.
 */
export const readImports = async (
    { facts }: Store,
    sessions: ReadonlyMap<OwnLinker, OwnSession>,
    parsedChanged: readonly string[],
    { firstExisting, contextNow, moduleAnswers, importedFiles }: ModuleReads,
    { readMarkers }: Markers,
    budget: Budget
) => {
    const first = contextNow();
    const imported = await budget.takeAll(
        parsedChanged
            .flatMap((path) => facts.get(path) ?? [])
            .flatMap((f): Promise<string | string[] | null>[] => {
                const l = linkerOf(f.path);
                const session = l?.kind === "own" ? sessions.get(l) : undefined;
                if (session) return session.imports(f, firstExisting);
                if (!isRulesFile(f)) return [];
                const rules = importingOf(f.path);
                return rules ? [importedFiles(f, rules, first)] : [];
            })
    );
    if (!imported.ok) return imported;
    const read = contextNow();
    const reexports = (f: RulesFile, rules: Importing, i: RulesImport): { from: RulesFile; next: Importing; j: RulesImport }[] => {
        if (i.name === null || i.name === "*" || i.unproven) return [];
        const from = facts.get(rules.moduleFiles(f.path, i.spec, i.level, read).find((p) => facts.has(p)) ?? "");
        const next = from && isRulesFile(from) ? importingOf(from.path) : null;
        if (!from || !isRulesFile(from) || !next) return [];
        return from.imports.filter((j) => j.local === i.name && !j.unproven).map((j) => ({ from, next, j }));
    };
    const hops = parsedChanged.flatMap((path) => {
        const f = facts.get(path);
        const rules = importingOf(path);
        return f && isRulesFile(f) && rules ? f.imports.flatMap((i) => reexports(f, rules, i)) : [];
    });
    // Every source's markers before any lookup: the lookups read one snapshot taken once all are in, so what they take can't follow which read settled first.
    await readMarkers(uniq(hops.map((h) => h.from.path)));
    const second = contextNow();
    return budget.takeAll(hops.map(({ from, next, j }) => moduleAnswers(next, from.path, j.spec, j.level, second)));
};

// Asked again after each round (Java), until no path is new or the budget is spent.
export const readWanted = ({ facts, texts, asked, inOrder }: Store, budget: Budget, changed: ReadonlySet<string>, exists: (path: string) => boolean | undefined) => {
    const live: ModuleContext = { known: readSoFar(texts), text: (path) => texts.get(path), exists, paths: readSoFar(texts) };
    const wanting = uniq([...facts.values()].flatMap((f) => (isRulesFile(f) ? [rulesLinkerOf(f.path)] : []))).filter(wants);
    const rounds = async (rules: Wanting): Promise<Result<void, ParserUnavailable>> => {
        const own = [...facts.values()].filter((f): f is RulesFile => isRulesFile(f) && rulesLinkerOf(f.path) === rules);
        const fresh = uniq(rules.wants(own, live, (path) => changed.has(path))).filter((path) => !asked(path));
        if (fresh.length === 0 || budget.spent()) return DONE;
        const took = await inOrder(fresh, budget.takeImported);
        return took.ok ? rounds(rules) : took;
    };
    return eachInTurn(wanting, rounds);
};
