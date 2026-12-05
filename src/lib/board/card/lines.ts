import { allLines, type DiffLine } from "../diff.ts";
import { groupBy, maxBy, range } from "../../../vendor/es-toolkit.ts";
import { highlightLine, type HighlightState } from "../../render/highlight.ts";
import type { DeclarationPin, ReviewFile } from "../review.ts";
import { runsOf } from "../../core/lists.ts";
import { expandTabs } from "../../core/text.ts";
import type { Row } from "./grid.ts";

type Span = { start: number; endA: number; endB: number };

// Null when the lines share too little for a mark to help.
const changedSpan = (a: string, b: string): Span | null => {
    let start = 0;
    // hot path: a character scan of every pair of lines an edit may join; range and findIndex took 35x as long.
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let endA = a.length;
    let endB = b.length;
    // hot path: the same scan from the ends.
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
        endA--;
        endB--;
    }
    // Shared indentation says nothing about whether two lines are the same line edited.
    const indent = Math.min(a.search(/\S|$/), b.search(/\S|$/), start);
    const shared = start - indent + (a.length - endA);
    if (shared < 4 || shared < (Math.max(a.length, b.length) - indent) * 0.3) return null;
    return { start, endA, endB };
};

/** Past this many added lines in one run, pairing costs more than the marks help. */
const MAX_PAIRED = 40;

const pairLines = (dels: readonly string[], adds: readonly string[]): ({ add: number; span: Span } | null)[] => {
    if (adds.length > MAX_PAIRED) return dels.map(() => null);
    // The cursor keeps the pairs in order: a deleted line looks only past the last match.
    const paired = dels.reduce<{ from: number; pairs: ({ add: number; span: Span } | null)[] }>(
        ({ from, pairs }, a) => {
            const spans = adds.slice(from).flatMap((b, k) => {
                const span = changedSpan(a, b);
                return span ? [{ add: from + k, span, score: span.start + (a.length - span.endA) }] : [];
            });
            const best = maxBy(spans, (s) => s.score);
            pairs.push(best ? { add: best.add, span: best.span } : null);
            return { from: best ? best.add + 1 : from, pairs };
        },
        { from: 0, pairs: [] }
    );
    return paired.pairs;
};

const changeRuns = (lines: readonly DiffLine[]): { dels: number[]; adds: number[] }[] =>
    runsOf(
        lines.map((l, i) => ({ t: l.t, i })),
        (l, before) => l.t !== before.t && !(before.t === "del" && l.t === "add")
    )
        .filter((run) => run[0].t === "del")
        .map((run) => ({ dels: run.filter((l) => l.t === "del").map((l) => l.i), adds: run.filter((l) => l.t === "add").map((l) => l.i) }));

// Stretches are `[from, to)`.
export const changedStretches = (lines: readonly DiffLine[]): Map<DiffLine, [number, number]> => {
    const texts = (indexes: readonly number[]) => indexes.map((i) => expandTabs(lines[i].text));
    return new Map(
        changeRuns(lines).flatMap((run) =>
            pairLines(texts(run.dels), texts(run.adds)).flatMap((pair, d): [DiffLine, [number, number]][] =>
                pair
                    ? [
                          [lines[run.dels[d]], [pair.span.start, pair.span.endA]],
                          [lines[run.adds[pair.add]], [pair.span.start, pair.span.endB]],
                      ]
                    : []
            )
        )
    );
};

export const highlightMarked = (text: string, lang: ReviewFile["lang"], state: HighlightState, [from, to]: [number, number]) =>
    from === to
        ? highlightLine(text, lang, state)
        : highlightLine(text.slice(0, from), lang, state) + `<mark>${highlightLine(text.slice(from, to), lang, state)}</mark>` + highlightLine(text.slice(to), lang, state);

export const lineRows = (lang: ReviewFile["lang"], lines: readonly DiffLine[]): Extract<Row, { kind: "line" }>[] => {
    const marks = changedStretches(lines);
    // The highlighter carries its state from each line to the next, so the lines go in order.
    const state: HighlightState = { inBlock: false };
    return lines.map((line) => {
        const text = expandTabs(line.text);
        const mark = marks.get(line);
        return { kind: "line", line, html: mark ? highlightMarked(text, lang, state, mark) : highlightLine(text, lang, state) };
    });
};

/**
 * Deletions sit above what replaced them; those at the declaration's very end, before the line after it. Unchanged lines
 * between hunks take their base number from the hunk above.
 */
export const pinLines = (pin: DeclarationPin, f: Pick<ReviewFile, "hunks">): DiffLine[] => {
    const { head, from, to } = pin;
    const all = allLines(f.hunks);
    const byHead = new Map(all.flatMap((l) => (l.n === undefined ? [] : [[l.n, l] as const])));
    const dels = groupBy(all.filter((l) => l.t === "del"), (l) => l.at);
    const offset = (n: number) => {
        const above = f.hunks.findLast((h) => h.newEnd < n);
        return above ? above.oldEnd - above.newEnd : 0;
    };
    const lines = range(from, to + 1).flatMap((n) => [...(dels[n] ?? []), byHead.get(n) ?? { t: "ctx" as const, o: n + offset(n), n, at: n, text: head[n - from] ?? "" }]);
    return pin.kind === "change" && pin.symbol.to > to ? [...lines, ...(dels[to + 1] ?? [])] : lines;
};
