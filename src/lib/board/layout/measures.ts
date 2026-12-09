import { CARD } from "../card/grid.ts";

/**
 * Canvas units, documented in one block as `CARD` is.
 *
 * - `clearance`: between any two cards or labels, and between a string and any card or label but its own two.
 * - `roomier`: tried in turn while links find no route. A wider column gap gives a string room to climb, a taller
 *   stack a second lane.
 * - `maxDrop`: how far below its band's top a card may sit to be level with the row that calls it: about one card.
 * - `restTestSpacing`: before a test right after its card, room for a string and its label.
 * - `fileGap`: between files and between lines in the bottom row, room for two files' frames.
 * - `frame`: a file's frame stands `pad` round its cards and `caption` above them, its path `fontSize` high.
 * - `label`: `flat` and `steep` run from a flat or steep string to its label's near edge.
 * - `header`: strings meet a card's side at its header's middle.
 * - `sag`: a string across hangs at its middle by `share` of its length, from `min` to `max`.
 * - `hug`: a string closer than `near` to any card's edge, its own cards' too, for `run` or more reads as that card's
 *   border.
 * - `detour`: R1' lanes stand `lane` apart, or `off` above or below a column, at most `reach` off the straight line;
 *   the course runs level `margin` past each column, with a bend every `step`.
 * - `fanIn`: the most strings of one kind into one card; the nearest win.
 * - `colour`: strings within `near` of each other for `run` or more count as close when colours are handed out.
 * - `back`: a back link's outer bends stand `lead` beyond the cards, its middle `top`.
 */
export const LAYOUT = {
    clearance: 8,
    stack: 48,
    columnGap: 160,
    roomier: [
        { gap: 240, stack: 48 },
        { gap: 240, stack: 58 },
    ],
    bandGap: 96,
    underGap: 72,
    maxDrop: 400,
    restSpacing: 48,
    restTestSpacing: 160,
    fileGap: 96,
    frame: { pad: 16, caption: 44, fontSize: 16 },
    minRowWidth: 2800,
    label: { size: 16, height: 22, flat: 6, steep: 10 },
    header: CARD.header / 2,
    sag: { share: 0.08, min: 20, max: 48 },
    hug: { near: 24, run: 120 },
    detour: { off: 24, reach: 320, lane: 10, margin: 16, step: 64 },
    fanIn: 3,
    colour: { near: 12, run: 60 },
    sweeps: 4,
    back: { lead: 48, top: 60 },
} as const;
