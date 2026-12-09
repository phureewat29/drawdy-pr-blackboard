import { describe, expect, it } from "@jest/globals";
import { present } from "../../test/result.ts";
import { loaded } from "../../test/suite.ts";
import { getOrThrow } from "../core/maps.ts";
import { excalidrawFixture, honoFixture, reviewOf, type SavedPr } from "../../test/fixture.ts";
import { nameRect } from "./card.ts";
import { planBoard, type BoardPlan } from "./layout.ts";
import type { Rect, Size } from "../core/geometry.ts";
import { stepsOf } from "./steps.ts";
import { VIEW, dragLimit, overviewBounds, overviewCamera, paneFrame, paneOpening, stepCamera, usable, type Camera } from "./camera.ts";

const hono = loaded(async () => {
    const review = await reviewOf(honoFixture());
    return { review, plan: planBoard(review) };
});
const linkedTo = (pin: string) =>
    hono().plan.strings.filter((s) => s.from.pin === pin || s.to.pin === pin).map((s) => getOrThrow(hono().plan.pins, s.from.pin === pin ? s.to.pin : s.from.pin));
const idOf = (name: string) => present(hono().review.pins.find((p) => p.name === name)).id;
const SCREENS: Size[] = [
    { width: 1280, height: 800 },
    { width: 1920, height: 1080 },
];

const onScreen = (camera: Camera, r: { x: number; y: number; width: number; height: number }) => ({
    left: (r.x - camera.rect.x) * camera.zoom,
    top: (r.y - camera.rect.y) * camera.zoom,
    right: (r.x + r.width - camera.rect.x) * camera.zoom,
    bottom: (r.y + r.height - camera.rect.y) * camera.zoom,
});

const shownWhole = (screen: Size, camera: Camera, r: { x: number; y: number; width: number; height: number }) => {
    const box = onScreen(camera, r);
    const view = usable(screen);
    return box.left >= view.x - 0.001 && box.right <= view.x + view.width + 0.001 && box.top >= view.y - 0.001 && box.bottom <= view.y + view.height + 0.001;
};

describe.each(SCREENS)("the camera at $width × $height", (screen) => {
    const view = usable(screen);
    const whole = (camera: Camera, r: Rect) => shownWhole(screen, camera, r);

    it("frames every hono step at zoom 0.8 to 1, the card whole or its top just below the toolbar", () => {
        const framed = stepsOf(hono().review).map((step) => {
            const card = getOrThrow(hono().plan.pins, step);
            const camera = present(stepCamera(card, screen, null, linkedTo(step), []));
            const box = onScreen(camera, card);
            const tall = card.height * camera.zoom > view.height - 2 * VIEW.margin;
            return {
                step,
                zoomed: camera.zoom >= VIEW.minZoom && camera.zoom <= VIEW.maxZoom,
                // The rect has the screen's shape, so fly-to-rect lands on exactly this zoom (toBeCloseTo's 6 digits).
                shaped: Math.abs(camera.rect.width / camera.rect.height - screen.width / screen.height) < 5e-7,
                shown: tall ? box.left >= view.x && box.right <= view.x + view.width && Math.abs(box.top - view.y - VIEW.margin) < 0.01 : whole(camera, card),
            };
        });
        expect(framed).toEqual(framed.map(({ step }) => ({ step, zoomed: true, shaped: true, shown: true })));
    });

    it.each(["src/compose.ts:4", "src/hono-base.ts:411"])("stays still when the card already shows whole at zoom 0.8 or more (%s)", (pin) => {
        const card = getOrThrow(hono().plan.pins, pin);
        const viewport = present(stepCamera(card, screen, null, linkedTo(pin), [])).rect;
        expect(stepCamera(card, screen, viewport, linkedTo(pin), [])).toBeNull();
        expect(stepCamera(card, screen, { ...viewport, x: viewport.x + 5000 }, linkedTo(pin), [])).not.toBeNull();
        expect(stepCamera(card, screen, { ...viewport, width: viewport.width * 3, height: viewport.height * 3 }, linkedTo(pin), [])).not.toBeNull();
    });

    it("opens View file from its top: from zoom 0.3, from past the card, or with no camera, the pane's top under the toolbar, the pane and the card's right 240 whole, at 0.8 to 1", () => {
        const card = { x: 2000, y: 500, width: 600, height: 400 };
        const far = { x: 0, y: 0, width: screen.width / 0.3, height: screen.height / 0.3 };
        // At zoom 1, the card's right edge just left of the view.
        const past = { x: card.x + card.width + 10, y: card.y - 200, width: screen.width, height: screen.height };
        const opened = Object.entries({ far, past, none: null }).map(([from, viewport]) => {
            const { pane, camera } = paneOpening(card, 5000, screen, viewport);
            const flown = present(camera);
            const wanted = { x: card.x + card.width - 240, y: card.y, width: 240 + VIEW.pane.gap + pane.width, height: pane.height };
            const landed = { ...flown.rect, width: screen.width / flown.zoom, height: screen.height / flown.zoom };
            return {
                from,
                zoomed: flown.zoom >= VIEW.minZoom && flown.zoom <= VIEW.maxZoom,
                top: onScreen(flown, pane).top - (view.y + VIEW.margin),
                tall: pane.height * flown.zoom - (view.height - 2 * VIEW.margin),
                shown: whole(flown, wanted),
                // Where it lands, it opens without moving again.
                still: paneOpening(card, 5000, screen, landed).camera === null,
            };
        });
        expect(opened).toEqual(["far", "past", "none"].map((from) => ({ from, zoomed: true, top: expect.closeTo(0, 3), tall: expect.closeTo(0, 3), shown: true, still: true })));
    });

    it("keeps the reader's zoom and the camera's left edge where the pane and the card's right 240 fit across, and moves the pane's top under the toolbar", () => {
        const card = { x: 100, y: 200, width: 300, height: 200 };
        const zoom = 0.8;
        // The card's right 240 and the pane, 984 wide in canvas units, fit at 0.8 on both screens.
        const viewport = { x: card.x + card.width - 240 - VIEW.margin / zoom - 20, y: 0, width: screen.width / zoom, height: screen.height / zoom };
        const { camera } = paneOpening(card, 300, screen, viewport);
        expect([camera?.zoom, camera?.rect.x, present(camera).rect.y + (VIEW.toolbar + VIEW.margin) / zoom]).toEqual([zoom, viewport.x, expect.closeTo(card.y, 6)]);
        expect(paneOpening(card, 300, screen, { ...viewport, y: present(camera).rect.y }).camera).toBeNull();
        expect(paneOpening(card, 300, screen, { ...viewport, x: viewport.x + 120 }).camera?.rect.x).toBeCloseTo(card.x + card.width - 240 - VIEW.margin / zoom, 6);
    });
});

describe("View file's pane", () => {
    it("sits 24 right of its card, top level with it, 720 wide in canvas units, as tall as its page up to the usable view less its margins", () => {
        const card = { x: 100, y: 200, width: 500, height: 300 };
        const screen = { width: 1600, height: 1000 };
        expect(paneOpening(card, 150.2, screen, null).pane).toEqual({ x: 624, y: 200, width: 720, height: 151 });
        expect(paneOpening(card, 5000, screen, null).pane.height).toBe(1000 - VIEW.toolbar - 2 * VIEW.margin);
        const half = { x: 0, y: 0, width: screen.width / 0.8, height: screen.height / 0.8 };
        expect(paneOpening(card, 5000, screen, half).pane.height).toBeCloseTo((1000 - VIEW.toolbar - 2 * VIEW.margin) / 0.8, 6);
    });

    it("shows the pane's right edge on a screen too narrow for the card's edge beside it, and its left on one too narrow for the pane", () => {
        const card = { x: 100, y: 200, width: 500, height: 300 };
        const right = paneOpening(card, 5000, { width: 1100, height: 800 }, null);
        const r = present(right.camera);
        expect(r.zoom).toBe(VIEW.minZoom);
        expect(r.rect.x + usable({ width: 1100, height: 800 }).width / r.zoom).toBeCloseTo(right.pane.x + right.pane.width + VIEW.margin / r.zoom, 6);
        const left = paneOpening(card, 5000, { width: 1000, height: 800 }, null);
        expect(present(left.camera).rect.x).toBeCloseTo(left.pane.x - VIEW.margin / VIEW.minZoom, 6);
    });

    it.each(SCREENS.flatMap((screen) => [0.3, 0.8, 1, 1.5].map((zoom) => ({ ...screen, zoom }))))(
        "is clipped to the usable view and drawn scaled by the zoom, its top-left where the camera puts it ($width × $height at $zoom)",
        ({ zoom, ...screen }) => {
            const size = { width: 720, height: 500 };
            const at = { x: 410.5, y: 233.25 };
            const { clip, transform } = paneFrame(at, zoom, size, screen);
            expect(clip).toEqual(usable(screen));
            const [, tx, ty, scale] = present(/^translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)$/.exec(transform)).map(Number);
            // CSS scales about the box's middle: its top-left lands at the clip's corner, plus the translation, plus what scaling moved it.
            expect(clip.x + tx + (size.width / 2) * (1 - scale)).toBeCloseTo(at.x, 1);
            expect(clip.y + ty + (size.height / 2) * (1 - scale)).toBeCloseTo(at.y, 1);
            expect(scale).toBeCloseTo(zoom, 4);
        }
    );

    it.each(SCREENS)("keeps a dragged header where it can be grabbed again: under the toolbar, on screen, 120 px clear of either side ($width × $height)", (screen) => {
        const header = { width: 664 * 0.8, height: 56 * 0.8 };
        const view = usable(screen);
        expect(dragLimit({ x: 300, y: 300 }, header, screen)).toEqual({ x: 300, y: 300 });
        expect(dragLimit({ x: -10_000, y: -10_000 }, header, screen)).toEqual({ x: 120 - header.width, y: VIEW.toolbar });
        expect(dragLimit({ x: 10_000, y: 10_000 }, header, screen)).toEqual({ x: view.x + view.width - 120, y: screen.height - header.height });
    });
});

describe("the camera's two rules on hono#5513", () => {
    const at = (name: string) => getOrThrow(hono().plan.pins, idOf(name));

    it("at 1920 × 1080 frames toError() with both its callers, and compose.test.ts with compose()", () => {
        const screen = { width: 1920, height: 1080 };
        const toError = present(stepCamera(at("toError()"), screen, null, linkedTo(idOf("toError()")), []));
        expect([shownWhole(screen, toError, at("#handleError()")), shownWhole(screen, toError, at("compose()"))]).toEqual([true, true]);
        const tests = present(stepCamera(at("compose.test.ts"), screen, null, linkedTo(idOf("compose.test.ts")), []));
        expect(shownWhole(screen, tests, at("compose()"))).toBe(true);
    });

    it("at 1280 × 800 frames toError() alone at 0.8, with less than 160 of room each side", () => {
        const screen = { width: 1280, height: 800 };
        const card = at("toError()");
        const camera = present(stepCamera(card, screen, null, linkedTo(idOf("toError()")), []));
        expect(camera.zoom).toBe(VIEW.minZoom);
        const box = onScreen(camera, card);
        const room = (box.left - usable(screen).x) / camera.zoom;
        expect(room).toBeGreaterThan(0);
        expect(room).toBeLessThan(VIEW.room);
        expect(shownWhole(screen, camera, card)).toBe(true);
    });
});

describe("the camera on a bottom-row step that can't frame its partner whole", () => {
    const at = (name: string) => getOrThrow(hono().plan.pins, idOf(name));
    const names = (pin: string) =>
        hono().plan.strings
            .filter((s) => s.from.pin === pin || s.to.pin === pin)
            .map((s) => (s.from.pin === pin ? s.to.pin : s.from.pin))
            .map((id) => nameRect(getOrThrow(hono().plan.pins, id), present(hono().review.pins.find((p) => p.id === id)).name, 1));

    it.each(SCREENS)("moves the frame toward the joined card's name, the card whole, at zoom 0.8 or more ($width × $height)", (screen) => {
        const view = usable(screen);
        const cases: [string, string, boolean][] = [
            // hono.test.ts and onError()'s name span about 1890 canvas units: 1510 px at 0.8, more than either screen has.
            ["hono.test.ts", "onError()", false],
            ["onError()", "hono.test.ts", screen.width === 1920],
            // From toError()'s name down to the imports card's foot is 906 units: 725 px at 0.8, more than the 688 that 1280 × 800 has.
            ["hono-base.ts imports", "toError()", screen.width === 1920],
        ];
        /** A name that can't fit pulls the card's far edge to the margin, so as much of the partner as possible shows: up for a name above it. */
        const pulled = (card: string, partner: string, name: Rect, box: ReturnType<typeof onScreen>) => {
            if (name.y + name.height <= at(card).y) return Math.abs(box.bottom - (view.y + view.height - VIEW.margin)) < 0.5;
            if (at(partner).x < at(card).x) return Math.abs(box.right - (view.x + view.width - VIEW.margin)) < 0.5;
            return Math.abs(box.left - (view.x + VIEW.margin)) < 0.5;
        };
        const framed = cases.map(([card, partner, fits]) => {
            const id = idOf(card);
            const camera = present(stepCamera(at(card), screen, null, linkedTo(id), names(id)));
            const name = nameRect(at(partner), partner, 1);
            return [card, camera.zoom >= VIEW.minZoom, shownWhole(screen, camera, at(card)), fits ? shownWhole(screen, camera, name) : pulled(card, partner, name, onScreen(camera, at(card)))];
        });
        expect(framed).toEqual(cases.map(([card]) => [card, true, true, true]));
    });

    it("moves no further than it needs: a name already in view leaves the card centred", () => {
        const screen = { width: 1920, height: 1080 };
        const card = at("onError()");
        const near = { x: card.x + card.width + 40, y: card.y, width: 80, height: 56 };
        expect(stepCamera(card, screen, null, [], [near])).toEqual(stepCamera(card, screen, null, [], []));
    });
});

describe("the camera and Drawdy's minimap", () => {
    const corner = (screen: Size) => ({ left: 0, right: VIEW.minimap.width, top: screen.height - VIEW.minimap.height, bottom: screen.height });
    const overlaps = (screen: Size, camera: Camera, r: Rect) => {
        const box = onScreen(camera, r);
        const c = corner(screen);
        return box.left < c.right - 0.001 && box.right > c.left + 0.001 && box.top < c.bottom - 0.001 && box.bottom > c.top + 0.001;
    };
    const boardOf = async (fixture: SavedPr) => {
        const review = await reviewOf(fixture);
        const plan = planBoard(review);
        const far = (pin: string) => plan.strings.filter((s) => s.from.pin === pin || s.to.pin === pin).map((s) => (s.from.pin === pin ? s.to.pin : s.from.pin));
        return { review, plan, far };
    };

    it.each(SCREENS)("a tall card with names up and to the right stays clear of it ($width × $height)", (screen) => {
        const card = { x: 0, y: 0, width: 640, height: 2400 };
        const names = [
            { x: 900, y: -300, width: 160, height: 56 },
            { x: 1500, y: -200, width: 160, height: 56 },
        ];
        const camera = present(stepCamera(card, screen, null, [], names));
        expect(overlaps(screen, camera, card)).toBe(false);
        expect(onScreen(camera, card).right).toBeLessThanOrEqual(usable(screen).width + 0.001);
    });

    it.each(SCREENS)("a short card pulled down and left toward a name it can't take in stays clear of it ($width × $height)", (screen) => {
        const card = { x: 0, y: 0, width: 600, height: 300 };
        const camera = present(stepCamera(card, screen, null, [], [{ x: -3000, y: 3000, width: 160, height: 56 }]));
        expect(overlaps(screen, camera, card)).toBe(false);
    });

    it.each(SCREENS)("no step on hono#5513 or excalidraw#12237 lands under it ($width × $height)", async (screen) => {
        const boards = await Promise.all([honoFixture(), excalidrawFixture()].map(boardOf));
        const under = boards.flatMap(({ review, plan, far }) =>
            stepsOf(review).map((step) => {
                const card = getOrThrow(plan.pins, step);
                const names = far(step).map((id) => nameRect(getOrThrow(plan.pins, id), present(review.pins.find((p) => p.id === id)).name, 1));
                const camera = present(stepCamera(card, screen, null, far(step).map((id) => getOrThrow(plan.pins, id)), names));
                return [step, overlaps(screen, camera, card)];
            })
        );
        expect(under).toEqual(under.map(([step]) => [step, false]));
    });

    it("moves a card that shows whole but sits under the minimap", () => {
        const screen = { width: 1920, height: 1080 };
        const card = { x: 20, y: 700, width: 400, height: 300 };
        const viewport = { x: 0, y: 0, width: 1920, height: 1080 };
        const camera = stepCamera(card, screen, viewport, [], []);
        expect(camera).not.toBeNull();
        expect(overlaps(screen, present(camera), card)).toBe(false);
    });
});

describe("the overview", () => {
    const prOf = (p: BoardPlan) => getOrThrow(p.pins, "pr");
    const codeOf = (p: BoardPlan) => [...p.pins].filter(([id]) => id !== "pr").map(([, r]) => r);

    it.each(SCREENS)("shows the whole board, centred in the usable view ($width × $height)", (screen) => {
        const bounds = present(overviewBounds(codeOf(hono().plan), prOf(hono().plan)));
        expect(bounds).toEqual({ x: 0, y: 0, width: 4369, height: 1586 });
        const camera = overviewCamera(bounds, screen);
        const view = usable(screen);
        const box = onScreen(camera, bounds);
        expect(box.left).toBeGreaterThanOrEqual(view.x + VIEW.margin - 0.001);
        expect(box.right).toBeLessThanOrEqual(view.x + view.width - VIEW.margin + 0.001);
        expect(box.top).toBeGreaterThanOrEqual(view.y + VIEW.margin - 0.001);
        expect(box.bottom).toBeLessThanOrEqual(view.y + view.height - VIEW.margin + 0.001);
        expect(Math.abs(box.left - view.x - (view.x + view.width - box.right))).toBeLessThan(0.01);
    });

    it("frames the code whole and the PR card no lower than the lowest code card, so a long description runs on below", () => {
        const pr = { x: 0, y: 0, width: 640, height: 5000 };
        const code = codeOf(hono().plan);
        const lowest = Math.max(...code.map((r) => r.y + r.height));
        expect(overviewBounds(code, pr)).toEqual({ x: 0, y: 0, width: 4369, height: lowest });
        // Dragged below the code, the PR card shows its top.
        expect(present(overviewBounds(code, { ...pr, y: lowest + 500 })).height).toBe(lowest + 500);
        expect(overviewBounds([], pr)).toEqual(pr);
    });
});
