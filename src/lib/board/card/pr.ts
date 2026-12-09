/** The board must read with the panel closed, so the PR card shows the whole description, however long. */

import { clamp, escape as escapeHtml, sumBy, upperFirst } from "../../../vendor/es-toolkit.ts";
import { icon } from "../../render/icons.ts";
import { MARKDOWN_CSS, blocksHeight, lexMarkdown, markdownBlocks, markdownHtml, segmentsHtml } from "../../render/markdown.ts";
import type { Review } from "../review.ts";
import { STATE_COLOURS } from "../palette.ts";
import { segments } from "../../render/segments.ts";
import { count, plural } from "../../core/text.ts";
import { CARD } from "./grid.ts";
import { BOARD_CARD_SCRIPT, cardCss, page } from "./html.ts";

/**
 * In px. `titleChar`: about how wide a character of the 20 px title runs. `meta`: from the title to the meta line's
 * foot. `rule`: 16 above the rule, the rule, 16 below.
 */
const PR = { width: 640, pad: 16, titleLine: 26, titleChar: 10.8, meta: 24, unpinned: 20, rule: 33 } as const;

type PrCardInput = Pick<Review, "pr" | "files" | "unpinned">;

/** `28 functions and 2 files not pinned`, or null when everything is. */
export const unpinnedText = ({ functions, files }: Review["unpinned"]): string | null => {
    const parts = [functions > 0 ? plural(functions, "function") : "", files > 0 ? plural(files, "file") : ""].filter(Boolean);
    return parts.length > 0 ? `${parts.join(" and ")} not pinned` : null;
};

type PrCard = {
    width: number;
    height: number;
    titleLines: number;
    estimate: number;
};

// A component's height is fixed when it is made, for every viewer, so the description is estimated a little over what Chrome lays out.
const measurePr = (review: PrCardInput) => {
    const tokens = lexMarkdown(review.pr.body);
    const inner = PR.width - 2 * PR.pad;
    const titleChars = sumBy(segments(review.pr.title), (s) => s.text.length * (s.code ? 1.15 : 1));
    const titleLines = clamp(Math.ceil((titleChars * PR.titleChar) / inner), 1, 3);
    const estimate = blocksHeight(markdownBlocks(tokens, inner));
    const top = CARD.header + PR.pad + titleLines * PR.titleLine + PR.meta + (unpinnedText(review.unpinned) ? PR.unpinned : 0) + (estimate > 0 ? PR.rule : 0);
    return { tokens, titleLines, estimate, height: top + estimate + PR.pad };
};

export const prCard = (review: PrCardInput): PrCard => {
    const { titleLines, estimate, height } = measurePr(review);
    return { width: PR.width, height, titleLines, estimate };
};

const prCss = () => `
.prchip { flex: none; border: 1px solid var(--line); border-radius: 999px; padding: 2px 9px; font: 12px/16px ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--ink2); }
.prchip.private { display: inline-flex; align-items: center; gap: 5px; font-family: ui-sans-serif, system-ui, sans-serif; }
.state { flex: none; border-radius: 999px; padding: 2px 10px; font: 600 12px/16px ui-sans-serif, system-ui, sans-serif; }
main { padding: ${PR.pad}px ${PR.pad}px 0; }
.title { font: 600 20px/${PR.titleLine}px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; overflow-wrap: anywhere; }
.title code { padding: .1em .35em; font: 85% ui-monospace, SFMono-Regular, Menlo, monospace; background: rgb(129 139 152 / .12); border-radius: 6px; }
.meta { margin-top: 4px; height: 20px; color: var(--ink2); font-size: 12.5px; line-height: 20px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.unpinned { height: ${PR.unpinned}px; line-height: ${PR.unpinned}px; font-size: 12.5px; color: var(--ink3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.rule { margin: 16px 0; border: 0; height: 1px; background: var(--line); }
`;

// Anyone who can open the board reads its cards, so a private repository's PR says so.
const privateChip = `<span class="prchip private">${icon("lock", 12)}Private</span>`;

const prHeader = ({ pr }: PrCardInput) =>
    `<header><span class="prchip">${escapeHtml(`${pr.ref.owner}/${pr.ref.name}#${pr.ref.number}`)}</span>${pr.private ? privateChip : ""}<span class="state" style="background:${STATE_COLOURS[pr.state]};color:#fff">${upperFirst(pr.state)}</span></header>`;

const prLead = (review: PrCardInput, titleLines: number) => {
    const { pr } = review;
    const unpinned = unpinnedText(review.unpinned);
    const clampCss = ` style="max-height:${titleLines * PR.titleLine}px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:${titleLines};-webkit-box-orient:vertical"`;
    return `<h1 class="title"${clampCss}>${segmentsHtml(segments(pr.title))}</h1>
<div class="meta">${escapeHtml(pr.author)} · ${plural(pr.changedFiles, "file")} · <span class="a mono">+${count(pr.additions)}</span> <span class="d mono">−${count(pr.deletions)}</span></div>${unpinned ? `<div class="unpinned">${unpinned}</div>` : ""}`;
};

// The description keeps its estimated height at most, against a teammate's fonts.
export const prCardHtml = (review: PrCardInput): string => {
    const m = measurePr(review);
    const css = `${cardCss()}${prCss()}${MARKDOWN_CSS}
.desc { max-height: ${m.estimate}px; overflow: hidden; }
`;
    const description = m.estimate > 0 ? `<hr class="rule"><div class="desc"><div class="md">${markdownHtml(m.tokens, "card")}</div></div>` : "";
    return page(css, `${prHeader(review)}<main>${prLead(review, m.titleLines)}${description}</main>`, { script: BOARD_CARD_SCRIPT });
};
