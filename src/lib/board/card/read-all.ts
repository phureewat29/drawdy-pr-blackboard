import { escape as escapeHtml, sumBy } from "../../../vendor/es-toolkit.ts";
import { isDeclaration, type Pin, type Review } from "../review.ts";
import { expandTabs } from "../../core/text.ts";
import { CARD, READ_ALL, gutterOf, type Row } from "./grid.ts";
import { cardCss, hangOf, headerHtml, page, rowsHtml } from "./html.ts";
import { declFileOf, declarationRows, fileDiffRows } from "./rows.ts";

// `height` estimates the page's height at a width, so the pane is no taller than its page.
export type ReadAllPage = { html: string; height: (width: number) => number };

export const wrapCount = (line: string, room: number): number => {
    const length = expandTabs(line).length;
    const fits = Math.max(1, Math.floor((room - CARD.codePad) / CARD.charWidth));
    return length <= fits ? 1 : 1 + Math.ceil((length - fits) / Math.max(8, fits - hangOf(line)));
};

const wrappedRows = (r: Row, room: number): number => (r.kind === "line" ? wrapCount(r.line.text, room) : 1);

export const readAllCss = () => `
html { overflow: auto; overscroll-behavior: contain; }
body { height: auto; overflow: visible; }
header { position: sticky; top: 0; z-index: 1; padding-right: ${READ_ALL.close}px; }
.r { height: auto; min-height: ${CARD.row}px; white-space: pre-wrap; }
.r > code { overflow: visible; text-overflow: clip; overflow-wrap: anywhere; user-select: text; }
.r:hover { box-shadow: inset 0 0 0 999px var(--hover); }
.fold, .gap { padding-left: 14px; }
`;

/**
 * Runs inside the iframe from its own text, so it may use only browser globals. Drawdy lays the pane out after the
 * page starts, which resets the scroll, so it scrolls again on each resize for two seconds, until the reader scrolls,
 * clicks or types. It sets `scrollTop`, as `scrollIntoView` would also scroll the pages around the iframe.
 */
export const readAllScript = () => {
    const go = () => {
        const target = document.querySelector(".focus") ?? document.querySelector(".r.add, .r.del");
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

const readAllRows = (pin: Pin, review: Pick<Review, "files" | "links">): Row[] => {
    if (isDeclaration(pin)) {
        const f = declFileOf(pin, review);
        return f ? declarationRows(pin, f, review) : [];
    }
    const file = review.files.find((f) => f.path === pin.path);
    return file ? fileDiffRows(file) : [];
};

// `focus` is a head line; null opens at the first change.
export const readAllOf = (pin: Pin, review: Pick<Review, "files" | "links">, focus: number | null): ReadAllPage => {
    const rows = readAllRows(pin, review);
    const look = { plain: pin.kind === "context", wrap: true };
    return {
        html: page(cardCss() + readAllCss(), headerHtml(pin) + rowsHtml(rows, look, focus), { script: `(${readAllScript.toString()})();` }),
        height: (width) => CARD.header + sumBy(rows, (r) => wrappedRows(r, width - gutterOf(pin)) * CARD.row) + CARD.padBottom,
    };
};

export const notePage = (header: string, text: string, css = ""): ReadAllPage => ({
    html: page(
        cardCss() + readAllCss() + css + ".note { padding: 16px 14px; color: var(--ink2); font-size: 13px; line-height: 18px; }",
        `${header}<p class="note">${escapeHtml(text)}</p>`
    ),
    // The note's padding, 16 above and below and 14 at each side; 18 px lines, 13 px sans running about 7 px a character.
    height: (width) => CARD.header + 32 + Math.ceil((text.length * 7) / (width - 28)) * 18,
});

export const readAllMessage = (name: string, text: string): ReadAllPage => notePage(`<header><span class="name">${escapeHtml(name)}</span></header>`, text);
