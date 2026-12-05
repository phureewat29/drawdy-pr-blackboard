/**
 * A card is an iframe, which can't report where it was clicked, so every card is a fixed grid kept as data: the layout
 * starts strings at a row from it, and the navigator turns a canvas click back into a row.
 */

import type { DiffLine } from "../diff.ts";
import { typedMethods } from "../../registry/language.ts";
import { isDeclaration, type Pin } from "../review.ts";
import type { TestCase } from "../test-cases.ts";

/**
 * Sizes in px. Documented here rather than on each field: esbuild keeps comments inside object literals, and the
 * object ships twice, in the driver and in the parser worker.
 *
 * - `charWidth`: one character of the 12.5 px code font.
 * - `gutter`: two line-number columns, the +/− column and the call arrow; `plainGutter`, on an unchanged caller's
 *   card, one line-number column and the arrow.
 * - `maxRows`: rows that start a string are never cut; `contextRows` is the cap on an unchanged caller's card.
 * - `context`: unchanged lines kept on each side of a change.
 */
export const CARD = {
    header: 56,
    row: 20,
    padBottom: 12,
    minWidth: 480,
    maxWidth: 880,
    charWidth: 7.6,
    gutter: 124,
    plainGutter: 68,
    codePad: 12,
    maxRows: 24,
    context: 2,
    contextRows: 10,
    maxCases: 12,
} as const;

// In px; `close` is the room on the right of the pane's header kept for its `✕`.
export const READ_ALL = { width: 720, close: 56 } as const;

export type Row =
    | { kind: "line"; line: DiffLine; html: string; call?: boolean }
    /** `⋯ 23 lines`; the last reads `· Read all`. With `cut`, nothing is folded: `count` lines from `from` are cut short at the card's edge. */
    | { kind: "fold"; count: number; from: number; to: number; tail: boolean; more: boolean; cut?: true }
    /** Unchanged lines between two hunks: the diff doesn't hold them, so nothing opens there. */
    | { kind: "gap"; count: number }
    /** `depth`: how many of the shown groups above the case hold it. */
    | { kind: "case"; test: TestCase; depth: number }
    | { kind: "info"; text: string; readAll?: boolean }
    /** `View full file`, left off when the card shows every line of its file already. */
    | { kind: "full" };

export type CardModel = {
    pin: string;
    rows: Row[];
    width: number;
    height: number;
    /** The row each outgoing link's string starts at, by link id. */
    anchors: Record<string, number>;
};

export const opensReadAll = (r: Row | undefined): boolean => (r?.kind === "fold" && r.tail) || (r?.kind === "info" && r.readAll === true);

// In px from the card's top; row -1 is the header.
export const rowMiddle = (row: number): number => (row < 0 ? CARD.header / 2 : CARD.header + row * CARD.row + CARD.row / 2);

// `line` is the head line Read all opens at, 0 for the first change.
type Fold = [y: number, line: number];

export const foldsOf = (card: CardModel): Fold[] =>
    card.rows.flatMap((r, i): Fold[] => {
        const y = CARD.header + i * CARD.row;
        if (r.kind === "fold") return [[y, r.from]];
        return r.kind === "info" && r.readAll ? [[y, 0]] : [];
    });

export const onRow = (top: number, y: number): boolean => y >= top && y < top + CARD.row;

export const foldAt = (folds: readonly Fold[], y: number): Fold | null => folds.find(([top]) => onRow(top, y)) ?? null;

export const fullFileRow = (card: CardModel): number | null => {
    const i = card.rows.findIndex((r) => r.kind === "full");
    return i < 0 ? null : CARD.header + i * CARD.row;
};

// The header's name is 15 px monospace, about `char` px a character, cut at `share` of the card's width.
export const NAME = { pad: 14, share: 0.52, char: 9.2 } as const;

// For a card drawn `scale` times its planned size. 9 px a character errs a little short of `NAME.char`.
export const nameRect = (card: { x: number; y: number; width: number }, name: string, scale: number): { x: number; y: number; width: number; height: number } => {
    const width = Math.min(name.length * 9, (card.width / scale) * NAME.share) + 4;
    return { x: card.x + NAME.pad * scale, y: card.y, width: width * scale, height: CARD.header * scale };
};

export const isTypedMethod = (pin: Pin): boolean => isDeclaration(pin) && typedMethods(pin.path);

export const gutterOf = (pin: Pick<Pin, "kind">): number => (pin.kind === "context" ? CARD.plainGutter : CARD.gutter);

// A typed method that doesn't fit loses its type from the left, never the method: `…ConfigFlow.async_step_user()`.
export const headerName = (pin: Pin, width: number): string => {
    const room = Math.floor(((width - 2 * NAME.pad) * NAME.share) / NAME.char);
    const parts = /^(\S+)(\.|::)([^\s.:()]+(?:\(\))?)$/.exec(pin.name);
    if (pin.name.length <= room || !parts || !isTypedMethod(pin)) return pin.name;
    const [, type, separator, method] = parts;
    const keep = room - 1 - separator.length - method.length;
    return keep >= 8 ? `…${type.slice(type.length - keep)}${separator}${method}` : method;
};
