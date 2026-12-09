import type { DiffLine } from "../diff.ts";
import { isDeclaration, type CodePin, type Pin } from "../review.ts";
import { dirOf, fileName } from "../../core/paths.ts";
import { count, expandTabs, plural } from "../../core/text.ts";
import { escape as escapeHtml } from "../../../vendor/es-toolkit.ts";
import { PALETTES, type Theme } from "../palette.ts";
import { CARD, headerName, type CardModel, type Row } from "./grid.ts";

const varsOf = (theme: Theme) => Object.entries(PALETTES[theme]).map(([k, v]) => `--${k}: ${v};`).join(" ");

/**
 * An iframe follows the `color-scheme` Drawdy sets on its page, so each reader sees the cards in their own theme, live
 * as they switch. WebKit follows the system instead.
 */
const themeVars = () => `:root { color-scheme: light dark; ${varsOf("light")} } @media (prefers-color-scheme: dark) { :root { ${varsOf("dark")} } }`;

const BASE_CSS = `
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { height: 100%; overflow: hidden; background: var(--bg); color: var(--ink); }
body { font: 13px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
.mono, code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; }
.a { color: var(--add); } .d { color: var(--del); }
`;

// A function, so the parser worker, which renders no card, leaves it out.
export const cardCss = (): string => `
header { height: ${CARD.header}px; display: flex; align-items: center; gap: 10px; padding: 0 14px; background: var(--bg2); border-bottom: 1px solid var(--line); white-space: nowrap; }
.name { flex: none; max-width: 52%; font: 600 15px/1 ui-monospace, SFMono-Regular, Menlo, monospace; overflow: hidden; text-overflow: ellipsis; }
.chip { flex: none; border-radius: 6px; padding: 3px 7px; font: 700 10.5px/1 ui-sans-serif, system-ui, sans-serif; letter-spacing: .06em; }
.chip.new { background: var(--add-gut); color: var(--add); } .chip.unchanged { background: var(--line); color: var(--ink2); } .chip.test { background: var(--blue); color: var(--bg); }
header.code { flex-direction: column; align-items: stretch; justify-content: center; gap: 6px; }
header .top { display: flex; align-items: center; gap: 10px; min-width: 0; }
header .file { display: flex; min-width: 0; color: var(--ink3); font: 12px/1.2 ui-monospace, Menlo, monospace; }
header .file .dir { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
header .file .base { flex: none; color: var(--ink2); }
header .file .lines { flex: none; white-space: pre; }
.counts { flex: none; margin-left: auto; font: 500 12.5px ui-monospace, Menlo, monospace; }
.r { height: ${CARD.row}px; line-height: ${CARD.row}px; display: grid; grid-template-columns: 44px 44px 20px 16px 1fr; white-space: pre; overflow: hidden; font: 12.5px/${CARD.row}px ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; }
.r > i { font-style: normal; text-align: right; padding-right: 8px; color: var(--ink3); font-size: 11.5px; }
.r > b { font-weight: 400; text-align: center; color: var(--ink3); }
.r > u { text-decoration: none; color: var(--ink); font-weight: 700; text-align: center; }
.r > code { overflow: hidden; text-overflow: ellipsis; padding-right: 12px; }
.add { background: var(--add-bg); } .add > i { background: var(--add-gut); } .add > b { color: var(--add); }
.del { background: var(--del-bg); } .del > i { background: var(--del-gut); } .del > b { color: var(--del); }
.plain .r { grid-template-columns: 52px 16px 1fr; color: var(--ink2); }
.gap, .fold, .info { height: ${CARD.row}px; line-height: ${CARD.row}px; padding: 0 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--ink3); font-size: 11.5px; }
.fold, .gap { font-family: ui-monospace, Menlo, monospace; padding-left: 112px; }
.fold.cases { padding-left: 52px; }
.link { color: var(--ink2); text-decoration: underline; text-underline-offset: 2px; }
.dots { font: 15px/1 ui-sans-serif, system-ui, sans-serif; }
.full .icon { vertical-align: -2px; margin: 0 1.5px; }
.info { color: var(--ink2); font-size: 12.5px; }
.case { height: ${CARD.row}px; line-height: ${CARD.row}px; padding-right: 14px; display: grid; grid-template-columns: 44px 20px 1fr; white-space: nowrap; overflow: hidden; font-size: 12.5px; }
.case > i { font-style: normal; text-align: right; padding-right: 8px; color: var(--ink3); font: 11.5px/${CARD.row}px ui-monospace, Menlo, monospace; }
.case > b { font-weight: 400; text-align: center; }
.case > span { overflow: hidden; text-overflow: ellipsis; }
.case.group > span { font-weight: 600; }
.case.removed { color: var(--ink3); text-decoration: line-through; }
.k { color: var(--k); } .s { color: var(--s); } .n { color: var(--n); } .c { color: var(--c); font-style: italic; } .f { color: var(--f); } .t { color: var(--t); }
mark { color: inherit; border-radius: 3px; background: var(--add-mark); }
.del mark { background: var(--del-mark); }
body.context { border: 1.5px dashed var(--ink3); border-radius: 12px; }
body.context header { background: transparent; color: var(--ink2); }
`;

const DOTS = `<span class="dots">⋯</span>`;
// Lucide 1.53.0's `file-code` (lucide.dev, ISC licence).
const FILE_ICON =
    '<svg class="icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M10 12.5 8 15l2 2.5"/><path d="m14 12.5 2 2.5-2 2.5"/></svg>';

// Every fold row opens View file at its lines, so each underlines what to click.
const foldText = (r: Extract<Row, { kind: "fold" }>) => `${DOTS} <span class="link">${plural(r.count, r.more ? "more line" : "line")}</span>`;

type RowLook = { plain: boolean; wrap?: boolean; focus?: boolean; cases?: boolean };

// In columns: two in from the line's own indent.
export const hangOf = (text: string): number => expandTabs(text).search(/[^ ]|$/) + 2;

export const hanging = (text: string): string => {
    const at = hangOf(text);
    return ` style="padding-left:${at}ch;text-indent:-${at}ch"`;
};

const SIGN: Record<DiffLine["t"], string> = { add: "+", del: "−", ctx: "" };

const lineHtml = ({ line: l, html, call }: Extract<Row, { kind: "line" }>, { plain, wrap, focus }: RowLook): string => {
    const arrow = call ? "→" : "";
    const code = `<code${wrap ? hanging(l.text) : ""}>${html || " "}</code>`;
    const r = focus ? "r focus" : "r";
    if (plain) return `<div class="${r} ctx" data-at="${l.at}"><i>${l.n ?? ""}</i><u>${arrow}</u>${code}</div>`;
    return `<div class="${r} ${l.t}" data-at="${l.at}"><i>${l.o ?? ""}</i><i>${l.n ?? ""}</i><b>${SIGN[l.t]}</b><u>${arrow}</u>${code}</div>`;
};

const caseHtml = ({ test: t, depth }: Extract<Row, { kind: "case" }>): string => {
    const indent = depth > 0 ? ` style="padding-left:${depth * 12}px"` : "";
    return `<div class="case${t.group ? " group" : ""}${t.t === "del" ? " removed" : ""}"><i>${t.at}</i><b class="${t.t === "add" ? "a" : "d"}">${SIGN[t.t]}</b><span${indent}>${escapeHtml(t.name)}</span></div>`;
};

const rowHtml = (row: Row, look: RowLook): string => {
    switch (row.kind) {
        case "gap":
            return `<div class="gap">${DOTS} ${plural(row.count, "line")}</div>`;
        case "fold":
            return `<div class="fold">${foldText(row)}</div>`;
        case "info":
            return `<div class="info">${escapeHtml(row.text)}</div>`;
        case "case":
            return caseHtml(row);
        case "line":
            return lineHtml(row, look);
        case "full":
            // It opens a pane as a fold row does, so it looks like one, its icon where a fold has `⋯`.
            return `<div class="fold full${look.cases ? " cases" : ""}">${FILE_ICON} <span class="link">View file</span></div>`;
    }
};

export const rowsHtml = (rows: readonly Row[], look: RowLook, focusAt: number | null = null): string => {
    const cases = rows.some((r) => r.kind === "case");
    return `<div class="${look.plain ? "plain" : ""}">${rows.map((r) => rowHtml(r, { ...look, cases, focus: r.kind === "line" && r.line.at === focusAt })).join("")}</div>`;
};

/**
 * Runs inside a board card, from its own text. Drawdy hands a board iframe the pointer once a reader clicks into it
 * ("Click to interact"), which would keep their clicks from the board, where a card's rows open View file. A card hands
 * the pointer straight back with Drawdy's escape message.
 */
const handBackScript = () => {
    const back = () => parent.postMessage({ type: "drawdy:iframe-escape" }, "*");
    addEventListener("focus", back);
    addEventListener("pointerdown", back, true);
};

export const BOARD_CARD_SCRIPT = `(${handBackScript.toString()})();`;

export const page = (css: string, body: string, { script = "", bodyClass = "" } = {}): string =>
    `<!doctype html><html><head><meta charset="utf-8"><style>${themeVars()}${BASE_CSS}${css}</style></head><body${bodyClass ? ` class="${bodyClass}"` : ""}>${body}${script ? `<script>${script}</script>` : ""}</body></html>`;

export const chipOf = (pin: Pick<Pin, "kind" | "status">): "NEW" | "UNCHANGED" | "TESTS" | null => {
    if (pin.kind === "test") return "TESTS";
    if (pin.kind === "context") return "UNCHANGED";
    return pin.status === "new" && pin.kind !== "pr" ? "NEW" : null;
};

const CHIP_CLASS = { NEW: "new", UNCHANGED: "unchanged", TESTS: "test" } as const;

export const whereOf = (pin: Pin): string => {
    if (pin.kind === "pr") return "";
    return isDeclaration(pin) ? `${pin.path} · ${pin.from}–${pin.to}` : pin.path;
};

/** The card's file under its name: the directory gives way first, so the file's own name always shows. */
const fileLine = (pin: CodePin): string => {
    const dir = pin.path.includes("/") ? `<span class="dir">${escapeHtml(dirOf(pin.path))}/</span>` : "";
    const lines = isDeclaration(pin) ? `<span class="lines"> · ${pin.from}–${pin.to}</span>` : "";
    return `<div class="file">${dir}<span class="base">${escapeHtml(fileName(pin.path))}</span>${lines}</div>`;
};

const headerHtml = (pin: CodePin, name: string): string => {
    const chip = chipOf(pin);
    const counts = pin.kind === "context" ? "" : `<span class="counts"><span class="a">+${count(pin.add)}</span> <span class="d">−${count(pin.del)}</span></span>`;
    return `<header class="code"><div class="top"><span class="name">${escapeHtml(name)}</span>${chip ? `<span class="chip ${CHIP_CLASS[chip]}">${chip}</span>` : ""}${counts}</div>${fileLine(pin)}</header>`;
};

export const cardHtml = (card: CardModel, pin: CodePin): string => {
    const plain = pin.kind === "context";
    return page(cardCss(), headerHtml(pin, headerName(pin, card.width)) + rowsHtml(card.rows, { plain }), { bodyClass: plain ? "context" : "", script: BOARD_CARD_SCRIPT });
};
