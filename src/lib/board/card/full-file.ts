import { textLines } from "../diff.ts";
import { escape as escapeHtml, minBy, sumBy } from "../../../vendor/es-toolkit.ts";
import { highlightLine, type HighlightState } from "../../render/highlight.ts";
import { languageOf } from "../../registry/language.ts";
import { isDeclaration, type CodePin, type Review } from "../review.ts";
import { dirOf, fileName } from "../../core/paths.ts";
import { count, expandTabs, plural } from "../../core/text.ts";
import { READ } from "../limits.ts";
import { CARD, READ_ALL, type CardModel } from "./grid.ts";
import { cardCss, hanging, page } from "./html.ts";
import { changedStretches, highlightMarked } from "./lines.ts";
import { notePage, readAllCss, readAllScript, wrapCount, type ReadAllPage } from "./read-all.ts";

type FullFileInput = Pick<Review, "pr" | "files">;

const SIGN_WIDTH = 20;

// As wide as the cards' up to line 9,999, wider past that.
const numberWidth = (lines: number) => Math.max(44, String(lines).length * 7 + 16);

/**
 * Rows are `<p>`s and colours short tags (`<k>` for `<span class="k">`), so a long file's page stays small: Drawdy is
 * sent the whole pane again on every camera move.
 */
const fullFileCss = () => `
header.file .path { display: flex; min-width: 0; font: 600 15px/1 ui-monospace, SFMono-Regular, Menlo, monospace; }
header.file .dir { min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--ink3); font-weight: 400; }
header.file .base { flex: none; }
header.file .where { flex: none; margin-left: auto; }
.lines { padding-bottom: ${CARD.padBottom}px; }
.lines > p { display: grid; grid-template-columns: var(--num) ${SIGN_WIDTH}px 1fr; min-height: ${CARD.row}px; white-space: pre-wrap; font: 12.5px/${CARD.row}px ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; }
.lines > p:hover { box-shadow: inset 0 0 0 999px var(--hover); }
.lines > p > i { font-style: normal; text-align: right; padding-right: 8px; color: var(--ink3); font-size: 11.5px; user-select: none; }
.lines > p > b { grid-column: 2; font-weight: 400; text-align: center; user-select: none; }
.lines > p > code { grid-column: 3; padding-right: ${CARD.codePad}px; overflow-wrap: anywhere; }
.lines > p.own > i { color: var(--ink2); box-shadow: inset 3px 0 0 var(--ink3); }
k { color: var(--k); } s { color: var(--s); text-decoration: none; } n { color: var(--n); } c { color: var(--c); font-style: italic; } f { color: var(--f); } t { color: var(--t); }
`;

// The highlighter never nests its spans, so one regex pass is safe.
const shortTags = (html: string) => html.replace(/<span class="([a-z])">([^<]*)<\/span>/g, "<$1>$2</$1>");

const fileHeader = (path: string, sha: string, lines?: number): string => {
    const dir = path.includes("/") ? `<span class="dir">${escapeHtml(dirOf(path))}/</span>` : "";
    const where = `PR head ${sha.slice(0, 7)}${lines === undefined ? "" : ` · ${plural(lines, "line")}`}`;
    return `<header class="file"><span class="path">${dir}<span class="base">${escapeHtml(fileName(path))}</span></span><span class="where">${where}</span></header>`;
};

export const fullFileMessage = (path: string, sha: string, text: string): ReadAllPage => notePage(fileHeader(path, sha), text, fullFileCss());

export const firstLineOf = (card: CardModel): number | null => {
    const row = card.rows.find((r) => r.kind === "line" || r.kind === "case");
    if (row?.kind === "line") return row.line.n ?? row.line.at;
    return row?.kind === "case" ? row.test.at : null;
};

const ownRanges = (pin: CodePin): { from: number; to: number }[] => {
    if (isDeclaration(pin)) return [{ from: pin.from, to: pin.to }];
    return pin.kind === "file" ? (pin.ranges ?? []) : [];
};

// Git's own test: a NUL in the first 8,000 characters.
const isBinary = (text: string) => text.slice(0, 8000).includes("\u0000");

// `text` is null when GitHub didn't send the file; `focus` is the head line the pane opens at.
export const fullFileOf = (pin: CodePin, review: FullFileInput, text: string | null, focus: number | null): ReadAllPage => {
    const { path } = pin;
    const sha = review.pr.headSha;
    const note = (words: string) => fullFileMessage(path, sha, words);
    if (text === null) return note("PR Blackboard couldn't read this file from GitHub. Try again in a moment.");
    // Before the length check: a binary file says it is not text, whatever its length.
    if (isBinary(text)) return note("This file isn't text, so PR Blackboard can't show it.");
    if (text.length > READ.chars) return note(`This file is ${count(text.length)} characters long, and PR Blackboard shows files up to ${count(READ.chars)}.`);
    const lines = textLines(text).map((l) => expandTabs(l.endsWith("\r") ? l.slice(0, -1) : l));
    if (lines.length === 0) return note("This file is empty.");

    const file = review.files.find((f) => f.path === path);
    const lang = file?.lang ?? languageOf(path);
    const added = new Map(
        (file?.hunks ?? []).flatMap((h) => {
            const marks = changedStretches(h.lines);
            return h.lines.flatMap((l): [number, [number, number] | null][] => (l.t === "add" && l.n !== undefined ? [[l.n, marks.get(l) ?? null]] : []));
        })
    );
    const own = ownRanges(pin);
    const target = focus !== null && focus >= 1 && focus <= lines.length ? focus : (minBy([...added.keys()], (n) => n) ?? null);
    const num = numberWidth(lines.length);
    // Four characters spare, as `wrapCount` only estimates.
    const room = READ_ALL.width - num - SIGN_WIDTH - 4 * CARD.charWidth;
    // The highlighter carries its state from each line to the next, so the lines go in order.
    const state: HighlightState = { inBlock: false };
    const rows = lines.map((line, i) => {
        const n = i + 1;
        const isAdded = added.has(n);
        const mark = added.get(n) ?? null;
        const html = shortTags(mark ? highlightMarked(line, lang, state, mark) : highlightLine(line, lang, state));
        const classes = [isAdded ? "add" : "", own.some((r) => n >= r.from && n <= r.to) ? "own" : "", n === target ? "focus" : ""].filter(Boolean).join(" ");
        const hang = wrapCount(line, room) > 1 ? hanging(line) : "";
        return `<p${classes ? ` class="${classes}"` : ""}><i>${n}</i>${isAdded ? "<b>+</b>" : ""}<code${hang}>${html || " "}</code></p>`;
    });
    return {
        html: page(cardCss() + readAllCss() + fullFileCss(), `${fileHeader(path, sha, lines.length)}<div class="lines" style="--num:${num}px">${rows.join("")}</div>`, {
            script: `(${readAllScript.toString()})();`,
        }),
        height: (width) => CARD.header + sumBy(lines, (line) => wrapCount(line, width - num - SIGN_WIDTH)) * CARD.row + CARD.padBottom,
    };
};
