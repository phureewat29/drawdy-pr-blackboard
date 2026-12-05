import { escape as escapeHtml } from "../../../vendor/es-toolkit.ts";
import { highlightLine, type HighlightState } from "../highlight.ts";
import { languageOfFence } from "../../registry/language.ts";
import { lookup } from "../../core/maps.ts";
import { expandTabs } from "../../core/text.ts";
import { chip, escapeText } from "./escape.ts";
import { inlineHtml } from "./inline.ts";
import type { MdToken } from "./lex.ts";
import { rawHtml, renderState, unclosed, type MarkdownMode, type RenderState } from "./raw-html.ts";

const ATTACHMENT = /^https:\/\/github\.com\/user-attachments\/(assets|files)\//;

const isAttachment = (t: MdToken) => {
    const parts = (t.tokens ?? []).filter((x) => !(x.type === "text" && !(x.text ?? "").trim()));
    return parts.length === 1 && parts[0].type === "link" && ATTACHMENT.test(parts[0].href ?? "") && (parts[0].text ?? "") === parts[0].href;
};

const DIFF_LINE: Record<string, string> = { "+": "l add", "-": "l del" };

const codeBlock = (t: MdToken): string => {
    const lines = (t.text ?? "").split("\n");
    const line = (cls: string, html: string) => `<div class="${cls}">${html || " "}</div>`;
    if ((t.lang ?? "").trim().toLowerCase().split(/\s+/)[0] === "diff") return `<pre><code>${lines.map((l) => line(DIFF_LINE[l.charAt(0)] ?? "l", escapeHtml(l))).join("")}</code></pre>`;
    const lang = languageOfFence(t.lang);
    const carry: HighlightState = { inBlock: false };
    return `<pre><code>${lines.map((l) => line("l", highlightLine(expandTabs(l), lang, carry))).join("")}</code></pre>`;
};

const ALERTS: Record<string, string> = { NOTE: "Note", TIP: "Tip", IMPORTANT: "Important", WARNING: "Warning", CAUTION: "Caution" };

const blockquote = (t: MdToken, state: RenderState): string => {
    const { alert } = t;
    if (!alert) return `<blockquote>${blocks(t.tokens, state)}</blockquote>`;
    const lead = alert.lead ? `<p>${inlineHtml(alert.lead, state)}</p>` : "";
    return `<blockquote class="md-alert ${alert.kind.toLowerCase()}"><p><strong>${ALERTS[alert.kind]}</strong></p>${lead}${blocks(t.tokens?.slice(1), state)}</blockquote>`;
};

const list = (t: MdToken, state: RenderState): string => {
    const tag = t.ordered ? "ol" : "ul";
    const start = t.ordered && typeof t.start === "number" && t.start !== 1 ? ` start="${Math.max(0, Math.floor(t.start))}"` : "";
    const items = (t.items ?? []).map((item) => {
        const box = item.task ? `<span class="md-box${item.checked ? " on" : ""}"></span>` : "";
        return `<li${item.task ? ' class="md-task"' : ""}>${box}${blocks(item.tokens, state)}</li>`;
    });
    return `<${tag}${start}>${items.join("")}</${tag}>`;
};

const align = (a: string | null) => (a === "left" || a === "right" || a === "center" ? ` style="text-align:${a}"` : "");

const table = (t: MdToken, state: RenderState): string => {
    const head = (t.header ?? []).map((c) => `<th${align(c.align)}>${inlineHtml(c.tokens, state)}</th>`).join("");
    const rows = (t.rows ?? []).map((row) => `<tr>${row.map((c) => `<td${align(c.align)}>${inlineHtml(c.tokens, state)}</td>`).join("")}</tr>`).join("");
    return `<table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
};

type BlockHtml = (t: MdToken, state: RenderState) => string;

const nothing: BlockHtml = () => "";

const otherBlock: BlockHtml = (t, state) => (t.tokens ? `<p>${inlineHtml(t.tokens, state)}</p>` : "");

const BLOCK = /* @__PURE__ */ lookup<BlockHtml>({
    paragraph: (t, state) => (isAttachment(t) ? `<p>${chip("Attachment")}</p>` : `<p>${inlineHtml(t.tokens, state)}</p>`),
    text: (t, state) => (t.tokens ? inlineHtml(t.tokens, state) : escapeText(t.text ?? "")),
    heading: (t, state) => {
        const level = Math.min(6, Math.max(1, t.depth ?? 1));
        return `<h${level}>${inlineHtml(t.tokens, state)}</h${level}>`;
    },
    code: codeBlock,
    hr: () => "<hr>",
    blockquote,
    list,
    table,
    space: nothing,
    def: nothing,
    checkbox: nothing,
});

const block = (t: MdToken, state: RenderState): string => {
    if (t.type === "html") {
        const body = rawHtml(t.text ?? "", state);
        // Text left from raw HTML reads as a paragraph; a details line or a chip already is one.
        return /^\s*$/.test(body) || /^<(p|details|\/details|summary)/.test(body.trim()) ? body : `<p>${body.trim()}</p>`;
    }
    if (state.drop) return "";
    return (BLOCK(t.type) ?? otherBlock)(t, state);
};

const blocks = (tokens: readonly MdToken[] | undefined, state: RenderState): string => (tokens ?? []).map((t) => block(t, state)).join("");

export const markdownHtml = (tokens: readonly MdToken[], mode: MarkdownMode): string => {
    const state = renderState(mode);
    const out = blocks(tokens, state);
    return out + unclosed(state);
};
