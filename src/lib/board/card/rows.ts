import type { DiffLine } from "../diff.ts";
import { firstResult } from "../../core/lists.ts";
import { plural } from "../../core/text.ts";
import { range, sumBy } from "../../../vendor/es-toolkit.ts";
import { languageOf } from "../../registry/language.ts";
import { isDeclaration, type CodePin, type DeclarationPin, type Link, type Pin, type Review, type ReviewFile } from "../review.ts";
import { CARD, type Row } from "./grid.ts";
import { lineRows, pinLines } from "./lines.ts";

export type CardInput = Pick<Review, "files" | "links" | "pins">;

// `always` never folds, `ifRoom` shows unless the card would be too long, `context` folds first.
const SHOW = { always: 3, ifRoom: 2, context: 1, never: 0 } as const;

type FilePin = Exclude<CodePin, DeclarationPin>;

export const outgoing = (review: Pick<Review, "links">, pin: string): Link[] => review.links.filter((l) => l.from === pin);

export const declFileOf = (pin: DeclarationPin, review: Pick<Review, "files">): Pick<ReviewFile, "hunks" | "lang"> | undefined =>
    review.files.find((x) => x.path === pin.path) ?? (pin.kind === "context" ? { hunks: [], lang: languageOf(pin.path) } : undefined);

// One hidden line shows instead of folding, at the end too, since its fold would take the same room.
const foldRows = (lang: ReviewFile["lang"], lines: readonly DiffLine[], priority: readonly number[], calls: ReadonlySet<number>, max: number): Row[] => {
    const highlighted = lineRows(lang, lines);
    const showing = (kept: readonly boolean[], cut: boolean): Row[] => {
        const rows: Row[] = [];
        // hot path: fitting a card runs this once per line that shows if there is room; runsOf over the indexes took 2.8x as long.
        for (let i = 0; i < lines.length; ) {
            if (kept[i]) {
                const n = lines[i].n;
                rows.push({ ...highlighted[i], ...(n !== undefined && calls.has(n) ? { call: true } : {}) });
                i++;
                continue;
            }
            let j = i;
            // hot path: the hidden lines one fold takes, in the same scan.
            while (j < lines.length && !kept[j]) j++;
            const tail = j === lines.length;
            if (j - i === 1) rows.push(highlighted[i]);
            else rows.push({ kind: "fold", count: j - i, from: lines[i].at, to: lines[j - 1].at, tail, more: tail && cut });
            i = j;
        }
        return rows;
    };
    const atLeast = (min: number) => priority.map((p) => p >= min);
    const fits = firstResult([SHOW.context, SHOW.ifRoom], (min) => {
        const rows = showing(atLeast(min), false);
        return rows.length <= max ? rows : null;
    });
    if (fits) return fits;
    const kept = priority.reduce<readonly boolean[]>((shown, p, i) => {
        if (p !== SHOW.ifRoom) return shown;
        const tried = shown.map((k, j) => k || j === i);
        return showing(tried, true).length > max ? shown : tried;
    }, atLeast(SHOW.always));
    return showing(kept, true);
};

const nearChanges = (count: number, changed: readonly number[]): boolean[] => Array.from({ length: count }, (_, i) => changed.some((c) => Math.abs(c - i) <= CARD.context));

// Such as a Python class's methods: their lines fold on the class's card, since their own cards show them.
const nestedIn = (pin: DeclarationPin, pins: readonly Pin[]): Pin[] =>
    pins.filter((q) => q.id !== pin.id && isDeclaration(q) && q.path === pin.path && pin.from <= q.from && q.to <= pin.to && (pin.from < q.from || q.to < pin.to));

// Blank lines go with the code below them, else above.
const ownLines = (lines: readonly DiffLine[], nested: readonly Pin[]): boolean[] => {
    const own = lines.map((l) => !nested.some((q) => l.at >= q.from && l.at <= q.to));
    if (nested.length === 0) return own;
    const blank = lines.map((l) => l.text.trim() === "");
    const filled = range(lines.length).filter((i) => !blank[i]);
    return own.map((mine, i) => {
        if (!blank[i]) return mine;
        const owner = filled.find((j) => j > i) ?? filled.findLast((j) => j < i);
        return owner === undefined ? mine : own[owner];
    });
};

const signatureEnd = (pin: DeclarationPin, start: number): number => {
    const ends = (n: number) => /(\{|=>|:|=)\s*$/.test((pin.head[n - pin.from] ?? "").trim());
    return range(start, Math.min(pin.to, start + 15) + 1).find(ends) ?? start;
};

type Marks = {
    start: number;
    starts: ReadonlySet<number>;
    calls: ReadonlySet<number>;
};

/** An unchanged caller shows its call rows; a short helper, calling no card, shows its body. */
const contextPriority = (lines: readonly DiffLine[], own: readonly boolean[], { start, starts, calls }: Marks): number[] => {
    const key = lines.map((l, i) => own[i] && (l.n === start || starts.has(l.n ?? -1) || calls.has(l.n ?? -1)));
    const nearKey = key.map((_, i) => key.slice(Math.max(0, i - 1), i + 2).some(Boolean));
    const showsBody = calls.size === 0;
    return key.map((k, i) => {
        if (k) return SHOW.always;
        return own[i] && (showsBody || nearKey[i]) ? SHOW.context : SHOW.never;
    });
};

const changePriority = (pin: DeclarationPin, lines: readonly DiffLine[], own: readonly boolean[], { start, starts, calls }: Marks): number[] => {
    const sigEnd = signatureEnd(pin, start);
    const near = nearChanges(lines.length, lines.flatMap((l, i) => (l.t === "ctx" || !own[i] ? [] : [i])));
    return lines.map((l, i) => {
        const n = l.n ?? -1;
        if (!own[i]) return SHOW.never;
        if ((l.t !== "del" && n === start) || starts.has(n)) return SHOW.always;
        if (l.t !== "ctx" || calls.has(n) || (n === sigEnd && sigEnd - start + 1 > 3)) return SHOW.ifRoom;
        return near[i] ? SHOW.context : SHOW.never;
    });
};

const declRows = (pin: DeclarationPin, review: CardInput): Row[] => {
    const f = declFileOf(pin, review);
    if (!f) return [{ kind: "info", text: "PR Blackboard couldn't read this file." }];
    const lines = pinLines(pin, f);
    const out = outgoing(review, pin.id);
    const marks: Marks = {
        start: pin.kind === "change" ? pin.symbol.start : pin.from,
        starts: new Set(out.map((l) => l.at).filter((n): n is number => n !== undefined)),
        calls: new Set(out.flatMap((l) => l.rows)),
    };
    const own = ownLines(lines, nestedIn(pin, review.pins));
    if (pin.kind === "context") return foldRows(f.lang, lines, contextPriority(lines, own, marks), marks.calls, CARD.contextRows);
    return foldRows(f.lang, lines, changePriority(pin, lines, own, marks), marks.calls, CARD.maxRows);
};

const NO_DIFF = "GitHub doesn't show this diff: the file is too large or not text.";

const EXCERPT_CONTEXT = 3;

const fileRows = (pin: FilePin, review: Pick<Review, "files">): Row[] => {
    const f = review.files.find((x) => x.path === pin.path);
    if (!f) return [{ kind: "info", text: "Nothing to show." }];
    if (!f.hasPatch) return [{ kind: "info", text: NO_DIFF }, ...(f.previousPath ? [{ kind: "info" as const, text: `Renamed from ${f.previousPath}.` }] : [])];
    if (f.hunks.length === 0) return [{ kind: "info", text: f.previousPath ? `Renamed from ${f.previousPath}, with no changes inside.` : "No changes inside the file." }];
    const ranges = pin.kind === "file" ? pin.ranges : undefined;
    const inRange = (l: DiffLine) => !ranges || ranges.some((r) => l.at >= r.from - EXCERPT_CONTEXT && l.at <= r.to + EXCERPT_CONTEXT);
    const shown = f.hunks.map((h) => h.lines.filter(inRange)).filter((lines) => lines.length > 0);
    const rows = shown.flatMap((lines, k): Row[] => {
        const end = shown[k - 1]?.at(-1)?.at;
        const gap: Row[] = end !== undefined && lines[0].at > end + 1 ? [{ kind: "gap", count: lines[0].at - end - 1 }] : [];
        const near = nearChanges(lines.length, lines.flatMap((l, i) => (l.t === "ctx" ? [] : [i])));
        const priority = lines.map((l, i) => {
            if (l.t !== "ctx") return SHOW.ifRoom;
            return near[i] ? SHOW.context : SHOW.never;
        });
        return [...gap, ...foldRows(f.lang, lines, priority, new Set(), Number.MAX_SAFE_INTEGER).filter((r) => !(r.kind === "fold" && r.tail))];
    });
    if (rows.length <= CARD.maxRows) return rows;
    const kept = rows.slice(0, CARD.maxRows - 1);
    const hidden = sumBy(rows.slice(kept.length), linesIn);
    return [...kept, { kind: "fold", count: hidden, from: 0, to: 0, tail: true, more: true }];
};

const linesIn = (r: Row): number => {
    switch (r.kind) {
        case "line":
            return 1;
        case "fold":
            return r.count;
        case "gap":
        case "case":
        case "info":
        case "full":
            return 0;
    }
};

const testRows = (pin: FilePin, review: Pick<Review, "files">): Row[] => {
    const f = review.files.find((x) => x.path === pin.path);
    if (!f) return [];
    const cases = f.cases.filter((c) => c.t === "add" || !f.cases.some((d) => d.t === "add" && d.at === c.at));
    if (cases.length === 0) return fileRows(pin, review);
    const shown = cases.slice(0, CARD.maxCases);
    // `open`: the indents of the groups still open; a case indented no deeper than a group closes it.
    const { rows } = shown.reduce<{ open: readonly number[]; rows: Row[] }>(
        ({ open, rows }, test) => {
            const above = open.filter((indent) => indent < test.indent);
            return { open: test.group ? [...above, test.indent] : above, rows: [...rows, { kind: "case", test, depth: above.length }] };
        },
        { open: [], rows: [] }
    );
    const more = cases.length - shown.length;
    return [...rows, { kind: "info", text: more > 0 ? `${plural(more, "more case")} · Read all` : "Test code · Read all", readAll: true }];
};

export const rowsOf = (pin: CodePin, review: CardInput): Row[] => {
    if (isDeclaration(pin)) return declRows(pin, review);
    return pin.kind === "test" ? testRows(pin, review) : fileRows(pin, review);
};

export const fileDiffRows = (f: ReviewFile): Row[] => {
    if (!f.hasPatch) return [{ kind: "info", text: NO_DIFF }];
    return f.hunks.flatMap((h, i): Row[] => {
        const before = i === 0 ? h.newStart - 1 : h.newStart - f.hunks[i - 1].newEnd - 1;
        return [...(before > 0 ? [{ kind: "gap" as const, count: before }] : []), ...lineRows(f.lang, h.lines)];
    });
};

export const declarationRows = (pin: DeclarationPin, f: Pick<ReviewFile, "hunks" | "lang">, review: Pick<Review, "links">): Row[] => {
    const calls = new Set(outgoing(review, pin.id).flatMap((l) => l.rows));
    return lineRows(f.lang, pinLines(pin, f)).map((r) => (r.line.n !== undefined && calls.has(r.line.n) ? { ...r, call: true } : r));
};
