import { range, sortBy } from "../../../vendor/es-toolkit.ts";
import { runsOf } from "../../core/lists.ts";
import { addedHunks, addedLines, allLines, parsePatch, textLines, type DiffLine, type Hunk } from "../diff.ts";
import type { PrFile } from "../../github/github.ts";
import { cardNameOf } from "../../engine/naming.ts";
import type { Facts, Unit } from "../../engine/pack.ts";
import { languageOf, packById, roleOf, type Language } from "../../registry/language.ts";
import { isBlank, isComment, isDecorator, lineUnits } from "../../registry/line-units.ts";
import { groupToMap } from "../../core/maps.ts";
import type { Analysed, ChangedUnit, LooseChange, ReviewFile } from "../review.ts";
import { testCases } from "../test-cases.ts";

export const pinFrom = (s: ChangedUnit) => Math.min(s.from, s.start);

// An added `nameLine` makes the declaration new.
type Declared = Pick<ChangedUnit, "id" | "name" | "cardName" | "kind" | "start" | "end"> & { nameLine: number };

type Placed<D> = { line: DiffLine; owner: D | null };

// Laid longest first, so the shortest span holding a line wins; on a tie, the first item, laid last.
const innermostByLine = <T>(items: readonly T[], count: number, span: (item: T) => readonly [number, number]): (T | undefined)[] => {
    const spans = items.map((item, i) => {
        const [from, to] = span(item);
        return { item, i, from, to };
    });
    return sortBy(spans, [(s) => s.from - s.to, (s) => -s.i]).reduce((best, s) => best.fill(s.item, Math.max(0, s.from), Math.min(s.to, count) + 1), new Array<T | undefined>(count + 1).fill(undefined));
};

const changeSpan = (lines: readonly DiffLine[]): Pick<ChangedUnit, "from" | "to" | "add" | "del"> => {
    const ats = lines.map((l) => l.at);
    return {
        from: ats.reduce((a, b) => Math.min(a, b)),
        to: ats.reduce((a, b) => Math.max(a, b)),
        add: lines.filter((l) => l.t === "add").length,
        del: lines.filter((l) => l.t === "del").length,
    };
};

const looseRuns = (path: string, lines: readonly DiffLine[]): LooseChange[] =>
    runsOf(
        [...lines].sort((a, b) => a.at - b.at),
        (l, before) => l.at - before.at > 6
    ).map((run) => ({ path, from: run[0].at, to: run[run.length - 1].at, add: run.filter((l) => l.t === "add").length, del: run.filter((l) => l.t === "del").length }));

const changesIn = <D extends Declared>(path: string, lang: Language, declared: readonly D[], placed: readonly Placed<D>[]) => {
    const linesOf = groupToMap(placed, (p) => p.owner);
    const added = addedLines(placed.map((p) => p.line));
    const owned = declared.flatMap((d) => {
        const lines = linesOf.get(d)?.map((p) => p.line);
        return lines ? [{ d, lines }] : [];
    });
    const symbols = owned.map(
        ({ d, lines }): ChangedUnit => ({
            id: d.id,
            path,
            lang,
            name: d.name,
            cardName: d.cardName,
            kind: d.kind,
            status: added.has(d.nameLine) ? "new" : "changed",
            start: d.start,
            end: d.end,
            ...changeSpan(lines),
        })
    );
    const loose = placed.flatMap(({ line, owner }) => (owner ? [] : [line]));
    return { symbols, loose: looseRuns(path, loose), owned: owned.map(({ d }) => d) };
};

const documented = <D>(lines: readonly string[], starts: ReadonlyMap<number, D>, line: number, lang: Language): D | null => {
    const doc = (text: string) => isBlank(text) || isComment(text, lang) || isDecorator(text);
    const stop = range(line, Math.min(lines.length, line + 60) + 1).find((i) => (i > line && starts.has(i)) || !doc(lines[i - 1]));
    return stop === undefined ? null : (starts.get(stop) ?? null);
};

/**
 * For a file no parser reads. A changed blank line goes with the changed line right above it; any other blank line is
 * left out.
 */
export const lineChanges = (path: string, lang: Language, head: readonly string[] | null, hunks: readonly Hunk[]): { symbols: ChangedUnit[]; loose: LooseChange[] } => {
    const changed = allLines(hunks).filter((l) => l.t !== "ctx");
    if (!head) return { symbols: [], loose: looseRuns(path, changed) };
    const naming = packById(lang)?.naming;
    const declared = lineUnits(head, lang).map(
        (d): Declared => ({ id: `${path}:${d.start}`, name: d.name, cardName: cardNameOf(d, naming), kind: d.kind, start: d.start, end: d.end, nameLine: d.start })
    );
    const starts = new Map(declared.map((d) => [d.start, d]));
    const innermost = innermostByLine(declared, head.length, (d) => [d.start, d.end]);
    // Undefined leaves the line out; null puts it in no declaration.
    const ownerOf = (l: DiffLine, previous: Placed<Declared> | undefined): Declared | null | undefined => {
        if (isBlank(l.text)) return previous && l.at - previous.line.at <= 1 ? previous.owner : undefined;
        const doc = isComment(l.text, lang) || isDecorator(l.text) ? documented(head, starts, l.at, lang) : null;
        return doc ?? innermost[l.at] ?? null;
    };
    // In order, as a blank line takes the owner of the line placed before it.
    const placed = changed.reduce<Placed<Declared>[]>((placed, line) => {
        const owner = ownerOf(line, placed.at(-1));
        if (owner !== undefined) placed.push({ line, owner });
        return placed;
    }, []);
    const { symbols, loose } = changesIn(path, lang, declared, placed);
    return { symbols, loose };
};

// A deletion's `at` is the head line after it.
const parsedChanges = (path: string, lang: Language, parsed: Facts, hunks: readonly Hunk[], nameOf: (u: Unit) => string) => {
    const text = parsed.flat.text.split("\n");
    const changed = allLines(hunks).filter((l) => l.t !== "ctx" && !(l.t === "add" && (text[l.at - 1] ?? "").trim() === ""));
    const declared = parsed.units.map((u) => ({ id: u.id, name: u.name, cardName: nameOf(u), kind: u.kind, start: u.startLine, end: u.endLine, nameLine: u.nameLine, unit: u }));
    const owners = innermostByLine(declared, text.length, (d) => [d.unit.docLine, d.end]);
    const { symbols, loose, owned } = changesIn(path, lang, declared, changed.map((line) => ({ line, owner: owners[line.at] ?? null })));
    return { symbols, loose, units: owned.map((d) => d.unit) };
};

// GitHub leaves the patch out of some files added whole.
const hunksOf = (patch: string | undefined, whole: string | undefined): Hunk[] => {
    if (patch) return parsePatch(patch);
    return whole === undefined ? [] : addedHunks(whole);
};

const lineCount = (text: string | undefined, added: boolean, hunks: readonly Hunk[]): number | undefined => {
    if (text !== undefined) return textLines(text).length;
    return added ? hunks.at(-1)?.newEnd : undefined;
};

export const reviewFiles = (prFiles: readonly PrFile[], analysed: Analysed, heads: ReadonlyMap<string, readonly string[]>, nameOf: (u: Unit) => string): { files: ReviewFile[]; units: Map<string, Unit> } => {
    const changesOf = (f: PrFile, role: ReviewFile["role"], lang: Language, hunks: readonly Hunk[]): { symbols: ChangedUnit[]; loose: LooseChange[]; units: Unit[] } => {
        const parsed = role === "code" && f.status !== "removed" ? analysed.facts.get(f.path) : undefined;
        if (parsed) return parsedChanges(f.path, lang, parsed, hunks, nameOf);
        return role === "code" ? { ...lineChanges(f.path, lang, heads.get(f.path) ?? null, hunks), units: [] } : { symbols: [], loose: [], units: [] };
    };
    const reviewed = prFiles.map((f): { file: ReviewFile; units: Unit[] } => {
        const role = roleOf(f.path);
        const lang = languageOf(f.path);
        const text = f.status === "removed" ? undefined : analysed.texts.get(f.path);
        const whole = f.patch === undefined && f.status === "added" ? text : undefined;
        const hunks = hunksOf(f.patch, whole);
        const found = changesOf(f, role, lang, hunks);
        const lines = lineCount(text, f.status === "added", hunks);
        const file: ReviewFile = {
            path: f.path,
            ...(f.previousPath ? { previousPath: f.previousPath } : {}),
            status: f.status,
            role,
            lang,
            additions: f.additions,
            deletions: f.deletions,
            hunks,
            hasPatch: f.patch !== undefined || whole !== undefined,
            ...(lines !== undefined ? { lines } : {}),
            units: found.symbols,
            // A loose run inside the lines a change card shows is already on that card.
            loose: found.loose.filter((r) => !found.symbols.some((s) => pinFrom(s) <= r.from && r.to <= s.end)),
            cases: role === "test" ? testCases(hunks) : [],
        };
        return { file, units: found.units };
    });
    return { files: reviewed.map((r) => r.file), units: new Map(reviewed.flatMap((r) => r.units.map((u) => [u.id, u] as const))) };
};
