import { runsOf } from "../core/lists.ts";

export type DiffLine = {
    t: "add" | "del" | "ctx";
    /** Base line number, on deleted and context lines. */
    o?: number;
    /** Head line number, on added and context lines. */
    n?: number;
    /** Head position: a deleted line takes the next head line's, so head ranges take in deletions. */
    at: number;
    text: string;
};

export type Hunk = {
    oldStart: number;
    newStart: number;
    /** Last head line the hunk shows (newStart - 1 when it shows none). */
    newEnd: number;
    oldEnd: number;
    lines: DiffLine[];
};

const HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

const diffLine = (line: string, o: number, n: number): DiffLine => {
    const text = line.slice(1);
    if (line[0] === "-") return { t: "del", o, text, at: n };
    if (line[0] === "+") return { t: "add", n, text, at: n };
    return { t: "ctx", o, n, text, at: n };
};

const hunkOf = (oldStart: number, newStart: number, body: readonly string[]): Hunk => {
    const lines: DiffLine[] = [];
    let o = oldStart;
    let n = newStart;
    // hot path: a one-pass scanner of every patch line; the base and head line counters are its state.
    for (const line of body) {
        if (line.startsWith("\\")) continue;
        const l = diffLine(line, o, n);
        lines.push(l);
        if (l.o !== undefined) o++;
        if (l.n !== undefined) n++;
    }
    return { oldStart, newStart, newEnd: n - 1, oldEnd: o - 1, lines };
};

export const parsePatch = (patch: string): Hunk[] =>
    runsOf(patch.split("\n"), (line) => HEADER.test(line)).flatMap(([first, ...body]) => {
        const header = HEADER.exec(first);
        return header ? [hunkOf(Number(header[1]), Number(header[2]), body)] : [];
    });

// A last line break ends the last line, so an empty text has none.
export const textLines = (text: string): string[] => {
    const lines = text.split("\n");
    if (lines.at(-1) === "") lines.pop();
    return lines;
};

export const addedHunks = (text: string): Hunk[] => {
    const lines = textLines(text);
    if (lines.length === 0) return [];
    return [{ oldStart: 0, newStart: 1, newEnd: lines.length, oldEnd: -1, lines: lines.map((line, i) => ({ t: "add", n: i + 1, text: line, at: i + 1 })) }];
};

export const allLines = (hunks: readonly Hunk[]): DiffLine[] => hunks.flatMap((h) => h.lines);

export const addedLines = (lines: readonly DiffLine[]): Set<number> => new Set(lines.flatMap((l) => (l.t === "add" && l.n !== undefined ? [l.n] : [])));
