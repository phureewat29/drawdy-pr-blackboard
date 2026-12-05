import { escape as escapeHtml } from "../../../vendor/es-toolkit.ts";
import { lookup } from "../../core/maps.ts";
import { emojify } from "../emoji.ts";
import type { Segment } from "../segments.ts";
import { escapeText, imageChip } from "./escape.ts";
import type { MdToken } from "./lex.ts";
import { rawHtml, type RenderState } from "./raw-html.ts";

type InlineHtml = (t: MdToken, state: RenderState) => string;

// `marked`'s emphasis types are tag names: `strong`, `em`, `del`.
const tagged: InlineHtml = (t, state) => `<${t.type}>${inlineHtml(t.tokens, state)}</${t.type}>`;

const otherInline: InlineHtml = (t) => escapeText(t.text ?? "");

const INLINE = /* @__PURE__ */ lookup<InlineHtml>({
    text: (t, state) => (t.tokens ? inlineHtml(t.tokens, state) : escapeText(emojify(t.text ?? ""))),
    escape: otherInline,
    strong: tagged,
    em: tagged,
    del: tagged,
    codespan: (t) => `<code>${escapeHtml(t.text ?? "")}</code>`,
    br: () => "<br>",
    link: (t, state) => `<span class="md-link" title="${escapeHtml(t.href ?? "")}">${inlineHtml(t.tokens, state)}</span>`,
    image: (t) => imageChip(t.text),
    checkbox: () => "",
});

const inlineToken = (t: MdToken, state: RenderState): string => {
    if (t.type === "html") return rawHtml(t.text ?? "", state);
    if (state.drop) return "";
    return (INLINE(t.type) ?? otherInline)(t, state);
};

export const inlineHtml = (tokens: readonly MdToken[] | undefined, state: RenderState): string => (tokens ?? []).map((t) => inlineToken(t, state)).join("");

export const segmentsHtml = (parts: readonly Segment[]): string => parts.map((s) => (s.code ? `<code>${escapeHtml(s.text)}</code>` : escapeText(s.text))).join("");
