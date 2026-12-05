/**
 * The description's raw HTML, which is untrusted: `<br>`, `<img>` (a chip; nothing is fetched), `<details>` and its
 * `<summary>` come out as this module writes them; any other tag is dropped and its text kept, but a raw-text element's
 * (`<script>`, `<style>`) text goes too.
 */

import { lookup } from "../../core/maps.ts";
import { escapeText, imageChip } from "./escape.ts";

/** `card` shows a `<details>` open, its summary a bold line, since nothing on a card can be clicked open; `page`, the panel's, keeps a real `<details>`. */
export type MarkdownMode = "card" | "page";

export type RenderState = {
    mode: MarkdownMode;
    /** In the panel, `<details>` left open, closed at the end. */
    open: number;
    /** On the card, a summary's bold line not closed yet: its `</summary>`, or its details' end, closes it. */
    summary: boolean;
    /** The raw-text element whose content is being dropped. */
    drop: string | null;
};

export const renderState = (mode: MarkdownMode): RenderState => ({ mode, open: 0, summary: false, drop: null });

const SUMMARY = ['<p class="md-details"><strong>', "</strong></p>"] as const;

// Elements whose content is never text to show.
const RAW = new Set(["script", "style", "textarea", "title", "noscript", "iframe", "template", "svg", "math", "object"]);

const attr = (attrs: string, name: string): string | null => {
    const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(attrs);
    return m ? (m[2] ?? m[3] ?? m[4] ?? "") : null;
};

type TagHtml = (close: boolean, state: RenderState, attrs: string) => string;

const DETAILS: Record<MarkdownMode, TagHtml> = {
    card: (close, state) => {
        if (!close || !state.summary) return "";
        state.summary = false;
        return SUMMARY[1];
    },
    page: (close, state) => {
        if (!close) {
            state.open++;
            return "<details>";
        }
        if (state.open === 0) return "";
        state.open--;
        return "</details>";
    },
};

const summaryTag: TagHtml = (close, state) => {
    if (state.mode === "page") return close ? "</summary>" : "<summary>";
    if (close !== state.summary) return "";
    state.summary = !close;
    return SUMMARY[close ? 1 : 0];
};

// A lookup, not an object: tag names are the description's, so any word may come.
const TAG = /* @__PURE__ */ lookup<TagHtml>({
    details: (close, state, attrs) => DETAILS[state.mode](close, state, attrs),
    summary: summaryTag,
    br: () => "<br>",
    img: (close, _, attrs) => (close ? "" : imageChip(attr(attrs, "alt"))),
});

const PIECE = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-zA-Z][\w-]*)([^>]*)>|[^<]+|</g;

const rawPiece = ([piece, slash, rawName, attrs]: RegExpExecArray, state: RenderState): string => {
    if (piece.startsWith("<!--")) return "";
    const name = rawName?.toLowerCase();
    const close = Boolean(slash);
    if (state.drop) {
        state.drop = close && name === state.drop ? null : state.drop;
        return "";
    }
    if (!name) return escapeText(piece);
    if (!close && RAW.has(name) && !/\/\s*$/.test(attrs)) {
        state.drop = name;
        return "";
    }
    return TAG(name)?.(close, state, attrs) ?? "";
};

export const rawHtml = (text: string, state: RenderState): string => Array.from(text.matchAll(PIECE), (m) => rawPiece(m, state)).join("");

export const unclosed = (state: RenderState): string => (state.summary ? SUMMARY[1] : "") + "</details>".repeat(state.open);
