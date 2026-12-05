/** A line-by-line tokenizer, precise enough to read a diff by, not a parser. */

import { escape as escapeHtml } from "../../vendor/es-toolkit.ts";
import { PACKS } from "../registry/packs.ts";
import type { Highlight } from "../engine/pack.ts";
import { packById, type Language } from "../registry/language.ts";

export type HighlightState = { inBlock: boolean };

const KEYWORDS = new Map(PACKS.flatMap((p) => (p.highlight && p.highlight.keywords ? [[p.id, new Set(p.highlight.keywords.split(" "))] as const] : [])));

const span = (cls: string, text: string) => `<span class="${cls}">${escapeHtml(text)}</span>`;

const stringEnd = (text: string, i: number): number => {
    let j = i + 1;
    // hot path: a one-pass string scanner, as `highlightLine`; a backslash skips the character after it
    while (j < text.length && text[j] !== text[i]) j += text[j] === "\\" ? 2 : 1;
    return j + 1;
};

const wordHtml = (word: string, after: string, keywords: ReadonlySet<string> | undefined, look: Highlight | undefined): string => {
    if (keywords?.has(word)) return span("k", word);
    if (after.startsWith("(") || (after.startsWith("<") && /^<[\w\s,.]*>\s*\(/.test(after))) return span("f", word);
    if (/^[A-Z][a-z0-9]/.test(word) && look?.types !== false) return span("t", word);
    return escapeHtml(word);
};

// Classes: c comment, s string, n number, k keyword, f call, t type.
export const highlightLine = (text: string, lang: Language, state: HighlightState): string => {
    const look = packById(lang)?.highlight;
    if (lang === "text" || look === false) return escapeHtml(text);
    const lineComment = look?.comment;
    const blocks = look?.blocks === true;
    const keywords = KEYWORDS.get(lang);
    let out = "";
    let i = 0;
    // hot path: a one-pass tokenizer over every line a card or pane shows, the open block comment its state
    while (i < text.length) {
        if (state.inBlock) {
            const end = text.indexOf("*/", i);
            const stop = end < 0 ? text.length : end + 2;
            out += span("c", text.slice(i, stop));
            i = stop;
            state.inBlock = end < 0;
            continue;
        }
        const rest = text.slice(i);
        if (blocks && rest.startsWith("/*")) {
            state.inBlock = true;
            out += span("c", "/*");
            i += 2;
            continue;
        }
        if (lineComment && rest.startsWith(lineComment)) {
            out += span("c", rest);
            break;
        }
        // A JSDoc or block comment's middle lines, seen without their opening.
        if (blocks && i === 0 && /^\s*\*(\s|\/|$)/.test(text)) {
            out += span("c", text);
            break;
        }
        const ch = text[i];
        if ((look?.strings ?? "\"'`").includes(ch)) {
            const end = stringEnd(text, i);
            out += span("s", text.slice(i, end));
            i = end;
            continue;
        }
        const num = /^\d[\d_]*(\.\d+)?([eE][+-]?\d+)?[a-zA-Z]*/.exec(rest);
        if (num && !/[\w$]/.test(text[i - 1] ?? "")) {
            out += span("n", num[0]);
            i += num[0].length;
            continue;
        }
        const word = /^[#@]?[A-Za-z_$][\w$]*/.exec(rest)?.[0];
        if (word) {
            out += wordHtml(word, text.slice(i + word.length).trimStart(), keywords, look);
            i += word.length;
            continue;
        }
        out += escapeHtml(ch);
        i += 1;
    }
    return out;
};
