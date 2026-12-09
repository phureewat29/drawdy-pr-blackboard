/**
 * The board elements for a review, each marked in its `meta` so PR Blackboard finds it again: after a reload, on a
 * teammate's screen, or on a click.
 */

import type { DomElementSchema, DrawdyElementSchema } from "@drawdy/driver-protocol";
import { cardHtml, foldsOf, prCardHtml, viewFileRow, type CardModel } from "../../lib/board/card.ts";
import * as z from "../../vendor/zod.ts";
import type { BoardPlan, PlannedString } from "../../lib/board/layout.ts";
import type { FileFrame } from "../../lib/board/layout/frames.ts";
import type { Rect } from "../../lib/core/geometry.ts";
import { getOrThrow } from "../../lib/core/maps.ts";
import { LINK_KINDS, type Review } from "../../lib/board/review.ts";
import { prKey } from "../../lib/github/pr-ref.ts";

const MARK = "prBlackboard";

/** The PR as `owner/repo#123`, at its head commit. */
const STAMP = { pr: z.string(), sha: z.string() };

/** What `part` an element is, and what it needs to be found again. Boards shared from older versions lack the optional fields. */
const boardMark = z.discriminatedUnion("part", [
    /** A card by pin id: the PR's (`pr`), or a code card (`pin`). */
    z.object({
        ...STAMP,
        part: z.enum(["pr", "pin"]),
        pin: z.string(),
        name: z.optional(z.string()),
        /** Its size when made: a resized card scales, it does not reflow. */
        width: z.optional(z.number()),
        height: z.optional(z.number()),
        /** On a code card: its fold rows, `[top, line]`, so a click on one opens View file there without the review. */
        folds: z.optional(z.array(z.tuple([z.number(), z.number()]))),
        /** On a code card: the top of its `View file` row, when it has one. */
        full: z.optional(z.number()),
        /** Its frame drawn over Drawdy's drag bar; a card from before shows its rows `DRAWDY_DRAG_BAR` lower. */
        lifted: z.optional(z.literal(true)),
    }),
    /** A string, by its link's id: the link's kind, both cards, and its colour as pinned (an index into `STRING_COLOURS`), so the panel names the link in it. */
    z.object({ ...STAMP, part: z.literal("link"), link: z.string(), kind: z.enum(LINK_KINDS), from: z.string(), to: z.string(), colour: z.optional(z.number()) }),
    /** A string's label, by its link's id, and the card the string leaves. */
    z.object({ ...STAMP, part: z.literal("label"), link: z.string(), pin: z.optional(z.string()) }),
    /** A file's frame, or the path above it. */
    z.object({ ...STAMP, part: z.literal("file"), path: z.string() }),
]);

export type BoardMark = z.Infer<typeof boardMark>;

export type CardMark = Extract<BoardMark, { part: "pr" | "pin" }>;

export const isCardMark = (mark: BoardMark): mark is CardMark => mark.part === "pr" || mark.part === "pin";

/** PR Blackboard's mark on an element, under `MARK` in its meta. Most elements have none, so it is parsed only when there. */
export const markOf = (meta: unknown): BoardMark | null =>
    typeof meta === "object" && meta !== null && MARK in meta ? (boardMark.safeParse(meta[MARK]).data ?? null) : null;

const stampOf = (review: Pick<Review, "pr">) => ({ pr: prKey(review.pr.ref), sha: review.pr.headSha });

const clickRows = (card: CardModel): Pick<CardMark, "folds" | "full"> => {
    const full = viewFileRow(card);
    return { folds: foldsOf(card), ...(full !== null ? { full } : {}) };
};

/** Drawdy tops every board iframe with a drag bar this tall (its `h-7`), above the page and in the same frame. */
export const DRAWDY_DRAG_BAR = 28;

/**
 * A component holding a page of HTML, framed like a card; a dashed frame is drawn by the page itself. The iframe's
 * frame is lifted by Drawdy's drag bar, so the box clips the bar and the page fills the card, its rows where the
 * board's click grid has them.
 */
const componentSchema = (html: string, width: number, height: number, framed: boolean): DomElementSchema => {
    const border = framed ? 1 : 0;
    return {
        type: "box",
        styles: {
            width: [width, "px"],
            height: [height, "px"],
            borderRadius: [12, "px"],
            overflow: "hidden",
            borderWidth: [border, "px"],
            borderType: "solid",
            borderColor: "rgba(127, 127, 127, 0.35)",
        },
        children: [
            {
                type: "iframe",
                child: { srcDoc: html },
                styles: { width: [100, "%"], height: [height - 2 * border + DRAWDY_DRAG_BAR, "px"], transform: `translateY(-${DRAWDY_DRAG_BAR}px)`, borderWidth: [0, "px"] },
            },
        ],
    };
};

/** Zinc 500: as quiet on Drawdy's light canvas (4.5:1) as on its dark one (3.9:1). */
const FRAME_INK = "#71717a";

const point = (p: { x: number; y: number }): [number, number] => [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10];

/**
 * The board's elements, files' frames first, under the cards, then the cards, then each string with its label: one
 * `add-drawdy-elements` call, one undo step. Nothing is grouped, so a click selects one card. Each card's mark holds what a click needs, and each string's its
 * kind, both cards and colour, so the board works without the review. A drag moves only a string's ends.
 */
export const reviewElements = (review: Review, plan: BoardPlan, newId: () => string): DrawdyElementSchema[] => {
    const pinIds = new Map([...plan.pins.keys()].map((id) => [id, newId()]));
    const linkIds = new Map(plan.strings.map((s) => [s.link, newId()]));

    const pins = new Map(review.pins.map((p) => [p.id, p]));

    const card = ([id, rect]: [string, Rect]): DrawdyElementSchema => {
        const pin = getOrThrow(pins, id);
        const pr = pin.kind === "pr";
        const html = pin.kind === "pr" ? prCardHtml(review) : cardHtml(getOrThrow(plan.cards, id), pin);
        return {
            type: "component",
            drawdyElementId: getOrThrow(pinIds, id),
            ...rect,
            schema: componentSchema(html, rect.width, rect.height, pin.kind !== "context"),
            meta: {
                [MARK]: {
                    ...stampOf(review),
                    part: pr ? "pr" : "pin",
                    pin: id,
                    name: pin.name,
                    width: rect.width,
                    height: rect.height,
                    lifted: true,
                    ...(pr ? {} : clickRows(getOrThrow(plan.cards, id))),
                } satisfies BoardMark,
            },
        };
    };

    const arrow = (s: PlannedString): DrawdyElementSchema => ({
        type: "arrow",
        drawdyElementId: getOrThrow(linkIds, s.link),
        color: s.style.color,
        strokeWidth: s.style.width,
        strokeDash: s.style.dash,
        bend: s.bend.map(point),
        startBinding: { drawdyElementId: getOrThrow(pinIds, s.from.pin), anchorX: s.from.anchorX, anchorY: s.from.anchorY },
        endBinding: { drawdyElementId: getOrThrow(pinIds, s.to.pin), anchorX: s.to.anchorX, anchorY: s.to.anchorY },
        meta: { [MARK]: { ...stampOf(review), part: "link", link: s.link, kind: s.kind, from: s.from.pin, to: s.to.pin, colour: s.colour } satisfies BoardMark },
    });

    const label = (s: PlannedString): DrawdyElementSchema[] =>
        s.label
            ? [
                  {
                      type: "text",
                      drawdyElementId: newId(),
                      x: s.label.x,
                      y: s.label.y,
                      text: s.label.text,
                      fontSize: s.label.fontSize,
                      color: s.style.color,
                      meta: { [MARK]: { ...stampOf(review), part: "label", link: s.link, pin: s.from.pin } satisfies BoardMark },
                  },
              ]
            : [];

    const frame = (f: FileFrame): DrawdyElementSchema[] => {
        const mark = { [MARK]: { ...stampOf(review), part: "file", path: f.path } satisfies BoardMark };
        return [
            { type: "shape", componentType: "rect", drawdyElementId: newId(), ...f.rect, strokeColor: FRAME_INK, fillColor: "transparent", strokeWidth: 1, cornerRadius: 20, roughness: 0, meta: mark },
            { type: "text", drawdyElementId: newId(), x: f.caption.x, y: f.caption.y, text: f.caption.text, fontSize: f.caption.fontSize, fontFamily: "mono", color: FRAME_INK, meta: mark },
        ];
    };

    return [...plan.frames.flatMap(frame), ...[...plan.pins].map(card), ...plan.strings.flatMap((s) => [arrow(s), ...label(s)])];
};
