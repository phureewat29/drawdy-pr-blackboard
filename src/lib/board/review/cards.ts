import { allLines } from "../diff.ts";
import { countBy, groupBy, minBy, partition, range, sortBy, sumBy, takeWhile, uniqBy } from "../../../vendor/es-toolkit.ts";
import { languageOf, packById, roleOf, type Language } from "../../registry/language.ts";
import type { Facts, Linker, Ref, Unit } from "../../engine/pack.ts";
import { firstResult } from "../../core/lists.ts";
import { getOrThrow } from "../../core/maps.ts";
import type { Band, CodePin, Draft, Lane, Pin, ReviewFile } from "../review.ts";
import { fileName } from "../../core/paths.ts";
import { isComment } from "../../registry/line-units.ts";
import { children, lineOf } from "../../engine/syntax.ts";
import { pinFrom } from "./changes.ts";
import { layThreads, type Edge } from "./threads.ts";

export type BoardContext = {
    files: readonly ReviewFile[];
    heads: ReadonlyMap<string, readonly string[]>;
    facts: ReadonlyMap<string, Facts>;
    refs: readonly Ref[];
    /** Only the changed declarations of parsed files. */
    units: ReadonlyMap<string, Unit>;
    nameOf: (u: Unit) => string;
    isImport: (path: string) => Linker["isImport"];
};

const nests = (a: Pick<Unit, "path" | "start" | "end">, b: Pick<Unit, "path" | "start" | "end">) => a.path === b.path && ((a.start <= b.start && b.end <= a.end) || (b.start <= a.start && a.end <= b.end));

const innermost = (units: readonly Unit[], path: string, offset: number): Unit | undefined =>
    minBy(units.filter((u) => u.path === path && u.start <= offset && offset < u.end), (u) => u.end - u.start);

/** The unit a declaration card shows: a changed one by its id, an unchanged caller by `ctx:` and its id. */
export const unitOfPin = (p: CodePin, { facts, units }: Pick<BoardContext, "facts" | "units">): Unit | undefined =>
    units.get(p.id) ?? (p.kind === "context" ? facts.get(p.path)?.units.find((u) => `ctx:${u.id}` === p.id) : undefined);

/**
 * Cards that share a name take the name of what holds them, joined as their language joins a member to its type:
 * `Primary.play()` beside `Loading.play()`, `class Outer.Inner`, `Parser::new()`. A name that already carries its
 * holder, as Go's `Server.Start()` does, and a name no other card has stay as they are; the header's file tells the rest
 * apart.
 */
export const withHolderNames = (pins: readonly Pin[], ctx: Pick<BoardContext, "facts" | "units">): Pin[] => {
    const counts = countBy(pins, (p) => p.name);
    const named = (p: CodePin): string => {
        const u = unitOfPin(p, ctx);
        const parent = u?.parent;
        const holder = parent === undefined ? undefined : ctx.facts.get(p.path)?.units.find((x) => x.id === parent)?.name;
        if (!u || holder === undefined) return p.name;
        const joined = `${holder}${packById(languageOf(p.path))?.naming?.member ?? "."}`;
        if (p.name.includes(joined)) return p.name;
        const at = p.name.lastIndexOf(u.name);
        return at < 0 ? `${joined}${p.name}` : `${p.name.slice(0, at)}${joined}${p.name.slice(at)}`;
    };
    return pins.map((p) => (p.kind === "pr" || counts[p.name] < 2 ? p : { ...p, name: named(p) }));
};

const prPin = (): Pin => ({ id: "pr", kind: "pr", name: "The PR", from: 0, to: 0, band: 0, lane: "flow", column: 0, status: "changed", add: 0, del: 0 });

const filePin = (f: ReviewFile, band: number, lane: Lane, column: number, ranges?: { from: number; to: number }[], name = fileName(f.path)): Pin => ({
    id: `file:${f.path}`,
    kind: "file",
    name,
    path: f.path,
    from: ranges ? Math.min(...ranges.map((r) => r.from)) : 1,
    to: ranges ? Math.max(...ranges.map((r) => r.to)) : Number.MAX_SAFE_INTEGER,
    band,
    lane,
    column,
    status: f.status === "added" ? "new" : "changed",
    add: ranges ? sumBy(f.loose, (l) => l.add) : f.additions,
    del: ranges ? sumBy(f.loose, (l) => l.del) : f.deletions,
    ...(ranges ? { ranges } : {}),
});

// In the bottom row until its links say which thread it covers.
const testPins = (files: readonly ReviewFile[], restBand: number): Pin[] =>
    files
        .filter((f) => f.role === "test")
        .map((t) => ({ id: `test:${t.path}`, kind: "test", name: fileName(t.path), path: t.path, from: 1, to: Number.MAX_SAFE_INTEGER, band: restBand, lane: "rest", column: 0, status: t.status === "added" ? "new" : "changed", add: t.additions, del: t.deletions }));

// A class never starts an edge, since its range holds every unchanged method.
const unitEdges = (changed: readonly Unit[], { refs, units }: BoardContext): Edge[] => {
    const changedUnits = groupBy(changed, (u) => u.path);
    const edgesOf = (r: Ref): Edge[] => {
        const src = innermost(changedUnits[r.path] ?? [], r.path, r.start);
        if (!src || src.kind === "class") return [];
        return r.units.flatMap((named) => {
            const target = !units.has(named.id) && r.alt ? r.alt : named;
            return units.has(target.id) && target.id !== src.id && !nests(src, target) ? [{ from: src.id, to: target.id }] : [];
        });
    };
    return uniqBy(refs.flatMap(edgesOf), edgeKey);
};

const edgeKey = (e: Edge) => `${e.from}>${e.to}`;

// For a PR with too few readable declarations.
export const fileBoard = ({ files, refs }: BoardContext): Omit<Draft, "links"> => {
    const code = files.filter((f) => f.role === "code");
    const codePaths = new Set(code.map((f) => f.path));
    const edges = refs
        .filter((r) => codePaths.has(r.path))
        .flatMap((r) => r.units.filter((u) => u.path !== r.path && codePaths.has(u.path)).map((u) => ({ from: `file:${r.path}`, to: `file:${u.path}` })));
    const fileOf = new Map(uniqBy(files, (f) => f.path).map((f) => [`file:${f.path}`, f]));
    const flow = layThreads(
        code.map((f) => `file:${f.path}`),
        uniqBy(edges, edgeKey),
        (id, band, column) => filePin(getOrThrow(fileOf, id), band, "flow", column)
    );
    const restBand = flow.bands.length;
    const inFlow = new Set(flow.pins.map((p) => p.id));
    const rest = files.filter((f) => f.role !== "test" && !inFlow.has(`file:${f.path}`)).map((f) => filePin(f, restBand, "rest", 0));
    return { mode: "files", pins: [prPin(), ...flow.pins, ...rest, ...testPins(files, restBand)], bands: flow.bands };
};

export const symbolBoard = (ctx: BoardContext): Omit<Draft, "links"> => {
    const { files, heads, units } = ctx;
    const symbols = files.flatMap((f) => f.units);
    // Parsed declarations first, as the linker's board orders them; the line patterns' after.
    const [parsed, patterned] = partition(symbols, (s) => units.has(s.id));
    const ids = [...parsed, ...patterned].map((s) => s.id);
    const symbolOf = new Map(symbols.map((s) => [s.id, s]));
    const changePin = (id: string, band: number, lane: Lane, column: number): Pin => {
        const s = getOrThrow(symbolOf, id);
        const from = pinFrom(s);
        return { id: s.id, kind: "change", name: s.cardName, path: s.path, symbol: s, from, to: s.end, band, lane, column, status: s.status, add: s.add, del: s.del, head: (heads.get(s.path) ?? []).slice(from - 1, s.end) };
    };
    const flow = layThreads(ids, unitEdges(parsed.flatMap((s) => units.get(s.id) ?? []), ctx), (id, band, column) => changePin(id, band, "flow", column));
    const restBand = flow.bands.length;
    const inFlow = new Set(flow.pins.map((p) => p.id));
    const rest = ids.filter((id) => !inFlow.has(id)).map((id) => changePin(id, restBand, "rest", 0));
    return { mode: "units", pins: [prPin(), ...flow.pins, ...rest, ...contextCallers(flow.bands, ctx), ...fileCards(ctx, restBand), ...testPins(files, restBand)], bands: flow.bands };
};

const isDeprecated = (lines: readonly string[], start: number, lang: Language): boolean => {
    const above = range(start - 1, Math.max(0, start - 41), -1).map((n) => lines[n - 1]);
    return takeWhile(above, (line) => isComment(line, lang) || /^\s*@/.test(line)).some((line) => /@deprecated\b/.test(line));
};

// A caller of two threads' entries gets one card, with the first. Threads join parsed declarations only.
const contextCallers = (bands: readonly Band[], ctx: BoardContext): Pin[] => {
    const { files, heads, facts, refs, units, nameOf } = ctx;
    const changedPaths = new Set(files.map((f) => f.path));
    const refsTo = groupBy(refs.flatMap((r) => r.units.map((u) => ({ id: u.id, r }))), (x) => x.id);
    const candidates = sortBy(
        [...facts.values()].filter((f) => roleOf(f.path) === "code").flatMap((f) => f.units.filter((u) => (u.kind === "function" || u.kind === "method") && !units.has(u.id))),
        [(u) => u.path, (u) => u.startLine]
    );
    const callerOf = (entry: Unit, band: number): Pin | null => {
        const sites = (refsTo[entry.id] ?? []).map((x) => x.r);
        if (sites.length === 0) return null;
        // The caller is the innermost unit around a reference, not a class around a changed method.
        const around = new Set(sites.map((s) => innermost(facts.get(s.path)?.units ?? [], s.path, s.start)));
        const nearness = (u: Unit) => {
            if (u.path === entry.path) return 0;
            return changedPaths.has(u.path) ? 1 : 2;
        };
        // A private name (`#x`) is reached from its own file only.
        const callers = candidates.filter((u) => around.has(u) && !nests(u, entry) && !(entry.name.startsWith("#") && u.path !== entry.path) && !isDeprecated(heads.get(u.path) ?? [], u.startLine, languageOf(u.path)));
        const u = minBy(callers, nearness);
        if (!u) return null;
        return { id: `ctx:${u.id}`, kind: "context", name: nameOf(u), path: u.path, from: u.startLine, to: u.endLine, band, lane: "flow", column: 0, status: "unchanged", add: 0, del: 0, head: (heads.get(u.path) ?? []).slice(u.startLine - 1, u.endLine) };
    };
    const firstCaller = (band: Band, b: number): Pin[] => {
        const caller = firstResult(band.entries, (entry) => {
            const unit = units.get(entry);
            return unit && callerOf(unit, b);
        });
        return caller ? [caller] : [];
    };
    return uniqBy(bands.flatMap(firstCaller), (p) => p.id);
};

// For a file no parser reads, whatever its language.
const IMPORT_LINE = /^\s*(import\b|from\s+\S+\s+import\b|export\s.*\bfrom\b|use\s|#include|require\(|const\s.*=\s*require\()/;

const importLines = (f: Facts, isImport: Linker["isImport"]): Set<number> => {
    if (!isImport) return new Set();
    const t = f.flat;
    return new Set(children(t, 0).filter((n) => isImport(t, n)).flatMap((n) => range(lineOf(t, t.start[n]), lineOf(t, Math.max(t.start[n], t.end[n] - 1)) + 1)));
};

const onlyImports = (f: ReviewFile, ranges: readonly { from: number; to: number }[], parsed: Facts | undefined, isImport: BoardContext["isImport"]): boolean => {
    const inImports = parsed ? importLines(parsed, isImport(parsed.path)) : new Set<number>();
    const lines = allLines(f.hunks).filter((l) => l.t !== "ctx" && l.text.trim() !== "" && ranges.some((r) => l.at >= r.from && l.at <= r.to));
    return lines.length > 0 && lines.every((l) => inImports.has(l.n ?? l.at) || IMPORT_LINE.test(l.text));
};

const fileCards = ({ files, facts, isImport }: BoardContext, band: number): Pin[] =>
    files.flatMap((f): Pin[] => {
        if (f.role === "test") return [];
        if (f.role !== "code" || f.units.length === 0) return [filePin(f, band, "rest", 0)];
        if (f.loose.length === 0) return [];
        const ranges = f.loose.map((l) => ({ from: l.from, to: l.to }));
        return [filePin(f, band, "rest", 0, ranges, `${fileName(f.path)}${onlyImports(f, ranges, facts.get(f.path), isImport) ? " imports" : ", other lines"}`)];
    });
