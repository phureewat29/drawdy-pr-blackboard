import { clamp } from "../../vendor/es-toolkit.ts";
import { CARD, NAME, gutterOf, isTypedMethod, type CardModel, type Row } from "./card/grid.ts";
import { outgoing, rowsOf, type CardInput } from "./card/rows.ts";
import type { CodePin, ReviewFile } from "./review.ts";
import { expandTabs } from "../core/text.ts";

export { foldAt, foldsOf, nameRect, onRow, viewFileRow, type CardModel } from "./card/grid.ts";
export { cardHtml, chipOf, whereOf } from "./card/html.ts";
export { linkGroups } from "./card/links.ts";
export { prCard, prCardHtml, unpinnedText } from "./card/pr.ts";
export { fileMessage, filePane, firstLineOf, paneMessage, readsWholeFile, type PanePage } from "./card/pane.ts";

const rowChars = (r: Row): number => {
    switch (r.kind) {
        case "line":
            return expandTabs(r.line.text).length;
        case "case":
            return r.test.name.length + 10 + r.depth * 2;
        case "info":
            return r.text.length * 0.9;
        case "fold":
        case "gap":
        case "full":
            return 0;
    }
};

const rowWidth = (r: Row): number => CARD.gutter + rowChars(r) * CARD.charWidth + 32;

// A typed method's card fits its whole name, as `headerName` measures it.
const headerWidth = (pin: CodePin): number => {
    const header = 220 + (pin.name.length + pin.path.length) * 7;
    const named = isTypedMethod(pin) ? Math.ceil((pin.name.length * NAME.char) / NAME.share + 2 * NAME.pad) + 1 : 0;
    return Math.max(header, named);
};

/** Every line of the file, none cut short at the card's edge, `room` px wide: a deleted file's diff holds all of its lines. */
const showsWholeFile = (rows: readonly Row[], file: Pick<ReviewFile, "status" | "lines"> | undefined, room: number): boolean => {
    if (!rows.every((r) => r.kind === "line" && rowChars(r) * CARD.charWidth <= room)) return false;
    if (file?.status === "removed") return true;
    const lines = file?.lines;
    if (lines === undefined) return false;
    const shown = new Set(rows.flatMap((r) => (r.kind === "line" && r.line.n !== undefined ? [r.line.n] : [])));
    return shown.size === lines && [...shown].every((n) => n >= 1 && n <= lines);
};

const withViewFileRow = (pin: CodePin, rows: Row[], review: CardInput, room: number): Row[] =>
    showsWholeFile(rows, review.files.find((f) => f.path === pin.path), room) ? rows : [...rows, { kind: "full" }];

export const pinCard = (pin: CodePin, review: CardInput): CardModel => {
    const built = rowsOf(pin, review);
    const width = Math.round(clamp(Math.max(headerWidth(pin), ...built.map(rowWidth)), CARD.minWidth, CARD.maxWidth));
    const rows = withViewFileRow(pin, built, review, width - gutterOf(pin) - CARD.codePad);
    const anchors = Object.fromEntries(
        outgoing(review, pin.id).flatMap((l) => {
            const i = rows.findIndex((r) => r.kind === "line" && r.line.t !== "del" && r.line.n === l.at);
            return i >= 0 ? [[l.id, i]] : [];
        })
    );
    return { pin: pin.id, rows, width, height: CARD.header + rows.length * CARD.row + CARD.padBottom, anchors };
};
