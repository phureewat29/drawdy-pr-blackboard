import { clamp } from "../../vendor/es-toolkit.ts";
import { CARD, NAME, gutterOf, isTypedMethod, opensReadAll, type CardModel, type Row } from "./card/grid.ts";
import { outgoing, rowsOf, type CardInput } from "./card/rows.ts";
import type { CodePin } from "./review.ts";
import { expandTabs } from "../core/text.ts";

export { foldAt, foldsOf, fullFileRow, nameRect, onRow, type CardModel } from "./card/grid.ts";
export { cardHtml, chipOf, whereOf } from "./card/html.ts";
export { linkGroups } from "./card/links.ts";
export { prCard, prCardHtml, unpinnedText } from "./card/pr.ts";
export { firstLineOf, fullFileMessage, fullFileOf } from "./card/full-file.ts";
export { readAllMessage, readAllOf, type ReadAllPage } from "./card/read-all.ts";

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

const withCutRow = (rows: Row[], room: number): Row[] => {
    const cut = rows.flatMap((r) => (r.kind === "line" && rowChars(r) * CARD.charWidth > room ? [r.line.at] : []));
    if (cut.length === 0 || opensReadAll(rows[rows.length - 1])) return rows;
    return [...rows, { kind: "fold", count: cut.length, from: cut[0], to: cut[0], tail: true, more: false, cut: true }];
};

const showsWholeFile = (rows: readonly Row[], lines: number | undefined): boolean => {
    if (lines === undefined || !rows.every((r) => r.kind === "line")) return false;
    const shown = new Set(rows.flatMap((r) => (r.kind === "line" && r.line.n !== undefined ? [r.line.n] : [])));
    return shown.size === lines && [...shown].every((n) => n >= 1 && n <= lines);
};

const withFullFileRow = (pin: CodePin, rows: Row[], review: CardInput): Row[] => {
    const file = review.files.find((f) => f.path === pin.path);
    if (file?.status === "removed" || showsWholeFile(rows, file?.lines)) return rows;
    return [...rows, { kind: "full" }];
};

export const pinCard = (pin: CodePin, review: CardInput): CardModel => {
    const built = rowsOf(pin, review);
    const width = Math.round(clamp(Math.max(headerWidth(pin), ...built.map(rowWidth)), CARD.minWidth, CARD.maxWidth));
    const rows = withFullFileRow(pin, withCutRow(built, width - gutterOf(pin) - CARD.codePad), review);
    const anchors = Object.fromEntries(
        outgoing(review, pin.id).flatMap((l) => {
            const i = rows.findIndex((r) => r.kind === "line" && r.line.t !== "del" && r.line.n === l.at);
            return i >= 0 ? [[l.id, i]] : [];
        })
    );
    return { pin: pin.id, rows, width, height: CARD.header + rows.length * CARD.row + CARD.padBottom, anchors };
};
