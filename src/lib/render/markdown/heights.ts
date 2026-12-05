/**
 * A description's height, estimated from its tokens: the driver can't measure HTML, and a card's height is fixed when it
 * is made.
 */

import { sum, sumBy } from "../../../vendor/es-toolkit.ts";
import { lookup } from "../../core/maps.ts";
import type { MdToken } from "./lex.ts";

type Visible = { chars: number; breaks: number };

const BREAK: Visible = { chars: 0, breaks: 1 };

type VisibleOf = (t: MdToken, text: string) => Visible;

const VISIBLE = /* @__PURE__ */ lookup<VisibleOf>({
    br: () => BREAK,
    image: (_, text) => ({ chars: 8 + text.length, breaks: 0 }),
    html: (_, text) => {
        if (/^<br/i.test(text)) return BREAK;
        return { chars: /^<img/i.test(text) ? 8 + text.length : 0, breaks: 0 };
    },
    codespan: (_, text) => ({ chars: text.length * 1.1 + 2, breaks: 0 }),
});

const otherVisible: VisibleOf = (t, text) => (t.tokens ? visible(t.tokens) : { chars: text.length, breaks: 0 });

const visibleOf = (t: MdToken): Visible => (VISIBLE(t.type) ?? otherVisible)(t, t.text ?? "");

const visible = (tokens: readonly MdToken[] | undefined): Visible =>
    (tokens ?? []).reduce((all, t) => {
        const v = visibleOf(t);
        return { chars: all.chars + v.chars, breaks: all.breaks + v.breaks };
    }, { chars: 0, breaks: 0 });

/**
 * GitHub's metrics, as `MARKDOWN_CSS` sets them, in px: `hr` counts its margins, `headingAbove` is a heading's or rule's
 * top margin, and `headingLine` is how many text lines each wrapped heading line takes.
 */
const M = { line: 21, gap: 16, charWidth: 7.2, indent: 32, codeLine: 20, codePad: 32, tableRow: 34, quotePad: 16, quoteIndent: 16, itemGap: 3.5, hr: 52, headingAbove: 24, headingLine: 1.4 } as const;
// By level, margins included.
const HEADING = [0, 84, 74, 62, 58, 56, 54];

const textHeight = (tokens: readonly MdToken[] | undefined, width: number) => {
    const { chars, breaks } = visible(tokens);
    return (Math.max(1, Math.ceil((chars * M.charWidth) / Math.max(1, width))) + breaks) * M.line;
};

/** How far the estimate runs over Chrome's measure, at least: a little room for another screen's fonts. */
const MARGIN = 1.03;

type HeightOf = (t: MdToken, w: number, nested: boolean) => number;

/**
 * A list's items .25em apart, and a nested list .25em below its item's text. In a loose list each item's paragraph
 * keeps 16 above instead, which the first one gives up to the block before the list.
 */
const listHeight: HeightOf = (t, w, nested) => {
    const items = (t.items ?? []).map((item) => Math.max(M.line, nestedHeight(item.tokens ?? [], w - M.indent)));
    const loose = (t.items ?? []).some((item) => item.tokens?.[0]?.type === "paragraph");
    const between = loose ? -M.gap : M.itemGap * (items.length - 1);
    return sum(items) + between + (nested ? M.itemGap : M.gap);
};

const HEIGHT = /* @__PURE__ */ lookup<HeightOf>({
    paragraph: (t, w) => textHeight(t.tokens, w) + M.gap,
    text: (t, w) => textHeight(t.tokens ?? [{ type: "text", text: t.text }], w),
    heading: (t, w) => HEADING[Math.min(6, t.depth ?? 1)] + (textHeight(t.tokens, w) / M.line - 1) * M.line * M.headingLine,
    code: (t) => (t.text ?? "").split("\n").length * M.codeLine + M.codePad + M.gap,
    hr: () => M.hr,
    table: (t) => ((t.rows?.length ?? 0) + 1) * M.tableRow + M.gap,
    blockquote: (t, w) => nestedHeight(t.tokens ?? [], w - M.quoteIndent) + M.quotePad,
    list: listHeight,
});

const blockHeight = (t: MdToken, w: number, nested: boolean): number => HEIGHT(t.type)?.(t, w, nested) ?? 0;

const nestedHeight = (tokens: readonly MdToken[], w: number) => sumBy(tokens, (t) => blockHeight(t, w, true));

// On the card a summary is a line of its own, and what follows it in the same piece of HTML another.
const htmlHeight = (t: MdToken, width: number) =>
    sumBy(
        (t.text ?? "").split(/<\/summary\s*>/i).map((part) => part.replace(/<!--[\s\S]*?(-->|$)|<[^>]*>/g, "")),
        (shown) => (/[^\s]/.test(shown) ? textHeight([{ type: "text", text: shown }], width) + M.gap : 0)
    );

// A heading's or rule's margin collapses into the gap below the block before; the first block has none above.
const collapsed = (t: MdToken, first: boolean): number => {
    if (t.type !== "heading" && t.type !== "hr") return 0;
    return first ? M.headingAbove : M.gap;
};

export const markdownBlocks = (tokens: readonly MdToken[], width: number): number[] => {
    const heights = tokens.map((t) => (t.type === "html" ? htmlHeight(t, width) : blockHeight(t, width, false)));
    const firstShown = heights.findIndex((h) => h > 0);
    return tokens.map((t, i) => heights[i] - collapsed(t, firstShown < 0 || i <= firstShown));
};

// The last block's gap below doesn't show.
export const blocksHeight = (blocks: readonly number[]): number => Math.ceil(Math.max(0, sum(blocks) - M.gap) * MARGIN);
