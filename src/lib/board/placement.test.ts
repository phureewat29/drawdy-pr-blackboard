import { describe, expect, it } from "@jest/globals";
import { inflate } from "../core/geometry.ts";
import { cornerAt, nearestTo, spotBeside, wantedRect } from "./placement.ts";

describe("where a new board goes", () => {
    it("is wanted just inside the view's top-left, or at the origin with no view", () => {
        expect(wantedRect({ x: 100, y: 200, width: 1000, height: 500 }, { width: 30, height: 40 })).toEqual({ x: 160, y: 240, width: 30, height: 40 });
        expect(wantedRect(null, { width: 30, height: 40 })).toEqual({ x: 0, y: 0, width: 30, height: 40 });
    });

    it.each([
        ["right of everything on the canvas", [{ x: 0, y: 0, width: 10, height: 10 }, { x: 50, y: -20, width: 20, height: 5 }], { x: 310, y: 7 }],
        ["where it was wanted when it sees nothing else", [], { x: 5, y: 7 }],
    ])("goes %s when something covers where it was wanted", (_, others, spot) => {
        expect(spotBeside({ x: 5, y: 7, width: 100, height: 100 }, others, 240)).toEqual(spot);
    });

    it("lands its card on a corner, and grows a rect on every side", () => {
        expect(cornerAt({ x: 10, y: 20 }, { x: 40, y: 60 }, { x: 100, y: 100 })).toEqual({ x: 70, y: 60 });
        expect(inflate({ x: 0, y: 0, width: 10, height: 10 }, 5)).toEqual({ x: -5, y: -5, width: 20, height: 20 });
    });
});

describe("the board nearest the reader", () => {
    it("is the one whose card's middle is nearest, a card off the canvas never", () => {
        const cards = [
            { key: "far", rect: { x: 1000, y: 0, width: 10, height: 10 } },
            { key: "near", rect: { x: 90, y: 90, width: 20, height: 20 } },
            { key: "gone", rect: undefined },
        ];
        expect(nearestTo(cards, { x: 100, y: 100 })).toBe("near");
        expect(nearestTo([{ key: "gone", rect: undefined }], { x: 0, y: 0 })).toBe("gone");
        expect(nearestTo([], { x: 0, y: 0 })).toBeUndefined();
    });
});
