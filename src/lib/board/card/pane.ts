/**
 * View file: the pane beside a card with the card's whole file at the PR's head, the PR's changes in place, as GitHub
 * shows a diff with every line expanded. Where the whole file can't be shown, it shows the card's part of the diff.
 */

import { textLines, type DiffLine } from "../diff.ts";
import { escape as escapeHtml, groupBy, minBy, sumBy } from "../../../vendor/es-toolkit.ts";
import { highlightLine, type HighlightState } from "../../render/highlight.ts";
import { languageOf } from "../../registry/language.ts";
import { isDeclaration, type CodePin, type Pin, type Review } from "../review.ts";
import { dirOf, fileName } from "../../core/paths.ts";
import { count, expandTabs, plural } from "../../core/text.ts";
import { READ } from "../limits.ts";
import { CARD, PANE, gutterOf, type CardModel, type Row } from "./grid.ts";
import { cardCss, hangOf, hanging, page, rowsHtml } from "./html.ts";
import { changedStretches, highlightMarked } from "./lines.ts";
import { declFileOf, declarationRows, fileDiffRows } from "./rows.ts";

type PaneInput = Pick<Review, "pr" | "files" | "links">;

// `height` estimates the page's height at a width, so the pane is no taller than its page.
export type PanePage = { html: string; height: (width: number) => number };

const SIGN_WIDTH = 20;
// The note's padding, 16 above and below and 14 at each side; 18 px lines, 13 px sans running about 7 px a character.
const noteHeight = (text: string, width: number) => 32 + Math.ceil((text.length * 7) / (width - 28)) * 18;

export const wrapCount = (line: string, room: number): number => {
    const length = expandTabs(line).length;
    const fits = Math.max(1, Math.floor((room - CARD.codePad) / CARD.charWidth));
    return length <= fits ? 1 : 1 + Math.ceil((length - fits) / Math.max(8, fits - hangOf(line)));
};

// As wide as the cards' up to line 9,999, wider past that.
const numberWidth = (lines: number) => Math.max(44, String(lines).length * 7 + 16);

/**
 * Rows of the whole file are `<p>`s and colours short tags (`<k>` for `<span class="k">`), so a long file's page stays
 * small: Drawdy is sent the whole pane again on every camera move.
 */
const paneCss = () => `
html { overflow: auto; overscroll-behavior: contain; }
body { height: auto; overflow: visible; }
header { position: sticky; top: 0; z-index: 1; padding-right: ${PANE.close}px; }
header .path { display: flex; min-width: 0; font: 600 15px/1 ui-monospace, SFMono-Regular, Menlo, monospace; }
header .dir { min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--ink3); font-weight: 400; }
header .base { flex: none; }
header .where { flex: none; margin-left: auto; }
.note { padding: 16px 14px; color: var(--ink2); font-size: 13px; line-height: 18px; }
.r { height: auto; min-height: ${CARD.row}px; white-space: pre-wrap; }
.r > code { overflow: visible; text-overflow: clip; overflow-wrap: anywhere; user-select: text; }
.r:hover, .lines > p:hover { box-shadow: inset 0 0 0 999px var(--hover); }
.fold, .gap { padding-left: 14px; }
.lines { padding-bottom: ${CARD.padBottom}px; }
.lines > p { display: grid; grid-template-columns: var(--num) ${SIGN_WIDTH}px 1fr; min-height: ${CARD.row}px; white-space: pre-wrap; font: 12.5px/${CARD.row}px ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; }
.lines > p > i { font-style: normal; text-align: right; padding-right: 8px; color: var(--ink3); font-size: 11.5px; user-select: none; }
.lines > p > b { grid-column: 2; font-weight: 400; text-align: center; user-select: none; }
.lines > p > code { grid-column: 3; padding-right: ${CARD.codePad}px; overflow-wrap: anywhere; user-select: text; }
.lines > p.own > i { color: var(--ink2); box-shadow: inset 3px 0 0 var(--ink3); }
k { color: var(--k); } s { color: var(--s); text-decoration: none; } n { color: var(--n); } c { color: var(--c); font-style: italic; } f { color: var(--f); } t { color: var(--t); }
`;

/**
 * Runs inside the iframe from its own text, so it may use only browser globals. Drawdy lays the pane out after the
 * page starts, which resets the scroll, so it scrolls again on each resize for two seconds, until the reader scrolls,
 * clicks or types. It sets `scrollTop`, as `scrollIntoView` would also scroll the pages around the iframe.
 */
export const paneScript = () => {
    const go = () => {
        const target = document.querySelector(".focus") ?? document.querySelector(".add, .del");
        const root = document.scrollingElement ?? document.documentElement;
        const head = document.querySelector("header")?.getBoundingClientRect().height ?? 0;
        if (!target || root.clientHeight <= 0) return;
        const docTop = (el: Element) => el.getBoundingClientRect().top + root.scrollTop - head;
        const wanted = docTop(target) - (root.clientHeight - head) / 3;
        const row = [...document.querySelectorAll("body > div > *")].find((el) => docTop(el) >= wanted - 0.5);
        root.scrollTop = Math.max(0, row ? docTop(row) : wanted);
    };
    const watch = new ResizeObserver(go);
    watch.observe(document.documentElement);
    const stop = () => watch.disconnect();
    ["wheel", "pointerdown", "keydown", "touchstart"].forEach((type) => window.addEventListener(type, stop, { once: true }));
    setTimeout(stop, 2000);
    go();
};

const PANE_SCRIPT = `(${paneScript.toString()})();`;

// The highlighter never nests its spans, so one regex pass is safe.
const shortTags = (html: string) => html.replace(/<span class="([a-z])">([^<]*)<\/span>/g, "<$1>$2</$1>");

const fileHeader = (path: string, sha: string, lines?: number): string => {
    const dir = path.includes("/") ? `<span class="dir">${escapeHtml(dirOf(path))}/</span>` : "";
    const where = `PR head ${sha.slice(0, 7)}${lines === undefined ? "" : ` · ${plural(lines, "line")}`}`;
    return `<header><span class="path">${dir}<span class="base">${escapeHtml(fileName(path))}</span></span><span class="where">${where}</span></header>`;
};

const notePage = (header: string, text: string): PanePage => ({
    html: page(cardCss() + paneCss(), `${header}<p class="note">${escapeHtml(text)}</p>`),
    height: (width) => CARD.header + noteHeight(text, width),
});

/** A pane saying what it waits for or why it can't open, under the card's name: before the review is in, that is all a board knows. */
export const paneMessage = (name: string, text: string): PanePage => notePage(`<header><span class="name">${escapeHtml(name)}</span></header>`, text);

export const fileMessage = (path: string, sha: string, text: string): PanePage => notePage(fileHeader(path, sha), text);

/** The head line a pane opened from the card itself starts at: its first line or case. */
export const firstLineOf = (card: CardModel): number | null => {
    const row = card.rows.find((r) => r.kind === "line" || r.kind === "case");
    if (row?.kind === "line") return row.line.n ?? row.line.at;
    return row?.kind === "case" ? row.test.at : null;
};

/** Whether the pane reads the file from GitHub: a file the PR deletes is whole in its diff. */
export const readsWholeFile = (pin: Pick<Pin, "path">, review: Pick<Review, "files">): boolean => review.files.find((f) => f.path === pin.path)?.status !== "removed";

const ownRanges = (pin: CodePin): { from: number; to: number }[] => {
    if (isDeclaration(pin)) return [{ from: pin.from, to: pin.to }];
    return pin.kind === "file" ? (pin.ranges ?? []) : [];
};

// Git's own test: a NUL in the first 8,000 characters.
const isBinary = (text: string) => text.slice(0, 8000).includes("\u0000");

const cardDiffRows = (pin: CodePin, review: PaneInput): Row[] => {
    if (isDeclaration(pin)) {
        const f = declFileOf(pin, review);
        return f ? declarationRows(pin, f, review) : [];
    }
    const file = review.files.find((f) => f.path === pin.path);
    return file ? fileDiffRows(file) : [];
};

const wrappedRows = (r: Row, room: number): number => (r.kind === "line" ? wrapCount(r.line.text, room) : 1);

/** The card's part of the diff, unfolded and wrapped, under `note` when the whole file was wanted. */
const diffPane = (pin: CodePin, review: PaneInput, focus: number | null, note: string | null): PanePage => {
    const rows = cardDiffRows(pin, review);
    const noted = note ? `<p class="note">${escapeHtml(note)}</p>` : "";
    return {
        html: page(cardCss() + paneCss(), fileHeader(pin.path, review.pr.headSha) + noted + rowsHtml(rows, { plain: pin.kind === "context", wrap: true }, focus), { script: PANE_SCRIPT }),
        height: (width) => CARD.header + (note ? noteHeight(note, width) : 0) + sumBy(rows, (r) => wrappedRows(r, width - gutterOf(pin)) * CARD.row) + CARD.padBottom,
    };
};

/** A line of the pane: a head line by its number, or a deleted line where it stood, before the head line `at`. */
type PaneLine = { n: number | null; at: number; text: string; html: string; sign: "add" | "del" | null };

/** The head file's lines, each deleted line before the head line it stood before, the file's end for the last ones. */
const paneLines = (lines: readonly string[], hunks: readonly { lines: readonly DiffLine[] }[], lang: ReturnType<typeof languageOf>): PaneLine[] => {
    const marks = new Map(hunks.flatMap((h) => [...changedStretches(h.lines)]));
    const added = new Map(hunks.flatMap((h) => h.lines.flatMap((l): [number, DiffLine][] => (l.t === "add" && l.n !== undefined ? [[l.n, l]] : []))));
    const deleted = groupBy(
        hunks.flatMap((h) => h.lines.filter((l) => l.t === "del")),
        (l) => Math.min(l.at, lines.length + 1)
    );
    // The highlighter carries its state from each line to the next, so each side's lines go in their own order.
    const head: HighlightState = { inBlock: false };
    const base: HighlightState = { inBlock: false };
    const html = (text: string, state: HighlightState, line: DiffLine | undefined) => {
        const mark = line && marks.get(line);
        return shortTags(mark ? highlightMarked(text, lang, state, mark) : highlightLine(text, lang, state));
    };
    const gone = (at: number): PaneLine[] =>
        (deleted[at] ?? []).map((l) => {
            const text = expandTabs(l.text);
            return { n: null, at, text, html: html(text, base, l), sign: "del" };
        });
    return [
        ...lines.flatMap((text, i) => {
            const n = i + 1;
            const line = added.get(n);
            return [...gone(n), { n, at: n, text, html: html(text, head, line), sign: line ? "add" : null } satisfies PaneLine];
        }),
        ...gone(lines.length + 1),
    ];
};

const SIGNS = { add: "+", del: "−" } as const;

const wholeFilePane = (pin: CodePin, review: PaneInput, text: string, focus: number | null): PanePage => {
    const lines = textLines(text).map((l) => expandTabs(l.endsWith("\r") ? l.slice(0, -1) : l));
    const file = review.files.find((f) => f.path === pin.path);
    const rows = paneLines(lines, file?.hunks ?? [], file?.lang ?? languageOf(pin.path));
    const own = ownRanges(pin);
    const target = focus !== null && focus >= 1 && focus <= lines.length + 1 ? focus : (minBy(rows.filter((r) => r.sign !== null), (r) => r.at)?.at ?? null);
    const focused = rows.find((r) => r.at === target);
    const num = numberWidth(lines.length);
    // Four characters spare, as `wrapCount` only estimates.
    const room = PANE.width - num - SIGN_WIDTH - 4 * CARD.charWidth;
    const isOwn = (n: number | null) => n !== null && own.some((o) => n >= o.from && n <= o.to);
    const html = rows.map((r) => {
        const classes = [r.sign ?? "", isOwn(r.n) ? "own" : "", r === focused ? "focus" : ""].filter(Boolean).join(" ");
        const hang = wrapCount(r.text, room) > 1 ? hanging(r.text) : "";
        return `<p${classes ? ` class="${classes}"` : ""}><i>${r.n ?? ""}</i>${r.sign ? `<b>${SIGNS[r.sign]}</b>` : ""}<code${hang}>${r.html || " "}</code></p>`;
    });
    return {
        html: page(cardCss() + paneCss(), `${fileHeader(pin.path, review.pr.headSha, lines.length)}<div class="lines" style="--num:${num}px">${html.join("")}</div>`, { script: PANE_SCRIPT }),
        height: (width) => CARD.header + sumBy(rows, (r) => wrapCount(r.text, width - num - SIGN_WIDTH)) * CARD.row + CARD.padBottom,
    };
};

const PART = "so here is the card's part of it";

/**
 * `text` is the file at the PR's head, null when GitHub didn't send it or when the pane doesn't read it, as for a file
 * the PR deletes. `focus` is the head line the pane opens at, else the first change.
 */
export const filePane = (pin: CodePin, review: PaneInput, text: string | null, focus: number | null): PanePage => {
    if (!readsWholeFile(pin, review)) return diffPane(pin, review, focus, null);
    if (text === null) return diffPane(pin, review, focus, `GitHub didn't send the whole file, ${PART}. Try again in a moment.`);
    const message = (words: string) => fileMessage(pin.path, review.pr.headSha, words);
    // Before the length check: a binary file says it is not text, whatever its length.
    if (isBinary(text)) return message("This file isn't text, so PR Blackboard can't show it.");
    if (text.length > READ.chars) return diffPane(pin, review, focus, `This file is ${count(text.length)} characters long, and PR Blackboard shows whole files up to ${count(READ.chars)}, ${PART}.`);
    if (textLines(text).length === 0) return message("This file is empty.");
    return wholeFilePane(pin, review, text, focus);
};
