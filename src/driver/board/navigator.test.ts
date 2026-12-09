import { describe, expect, it, jest } from "@jest/globals";
import type { DomElementSchema, DrawdyElementSchema } from "@drawdy/driver-protocol";
import { foldsOf } from "../../lib/board/card.ts";
import { CARD, rowMiddle } from "../../lib/board/card/grid.ts";
import { PALETTES } from "../../lib/board/palette.ts";
import { planBoard, shiftPlan } from "../../lib/board/layout.ts";
import type { Review } from "../../lib/board/review.ts";
import { prKey } from "../../lib/github/pr-ref.ts";
import { err, ok } from "../../lib/core/result.ts";
import { VIEW } from "../../lib/board/camera.ts";
import { fakeHost, idsOf, srcDocOf } from "../../test/fake-host.ts";
import { honoFixture, reviewOf } from "../../test/fixture.ts";
import { present } from "../../test/result.ts";
import { gate, idsFrom, loaded } from "../../test/suite.ts";
import { deferred } from "../../lib/core/promises.ts";
import { invariant } from "../../vendor/es-toolkit.ts";
import { DRAWDY_DRAG_BAR, isCardMark, markOf, reviewElements, type CardMark } from "./elements.ts";
import { boardIndexOf } from "./board.ts";
import type { Handlers, RequestOf } from "../host/ddp.ts";
import type { Failure } from "../report/failure.ts";
import type { ReadFile } from "../github/files.ts";
import { across, createNavigator, keptOn, onCard, overviewOf, switched, type Navigator } from "./navigator.ts";
import type { LoadReview } from "./panes.ts";
import { CLOSE_BUTTON, DRAG_HANDLE, createPopover } from "./popover.ts";
import { annotationOf, sentenceOf } from "../report/words.ts";

const hono = loaded(() => reviewOf(honoFixture()));

/** A card as versions before the lifted frame drew it: Drawdy shows its page below the drag bar. */
const withoutLift = (e: DrawdyElementSchema): DrawdyElementSchema => {
    const mark = markOf(e.meta);
    if (mark === null || !isCardMark(mark)) return e;
    const { lifted: _, ...before } = mark;
    return { ...e, meta: { prBlackboard: before } };
};

/** Where the popover was put and what it showed: an open or a redraw. */
type Placement = Pick<RequestOf<"command:dom:update-floating-element">, "position" | "schema">;

/**
 * hono#5513 pinned on a fake host. `panel` sets the board as the panel does, index and review; without it the
 * navigator starts from nothing, as after a reload or on a teammate's screen.
 */
const setup = (options: { panel?: boolean; extra?: Handlers; load?: (key: string, at: string) => Promise<Review>; failure?: Failure; read?: ReadFile; drawnBeforeLift?: boolean } = {}) => {
    const review = hono();
    const plan = shiftPlan(planBoard(review), { x: 1000, y: 500 });
    const host = fakeHost(undefined, options.extra);
    const elements = reviewElements(review, plan, idsFrom("e")).map((e) => (options.drawnBeforeLift ? withoutLift(e) : e));
    const { pinIds, linkIds } = idsOf(elements);
    host.add(...elements);
    const marked = () => host.marks();
    const markAt = (id: string): CardMark => {
        const { mark } = present(marked().find((e) => e.id === id), `${id}'s mark`);
        invariant(isCardMark(mark), `${id} is no card`);
        return mark;
    };
    const popover = createPopover({ ddp: host.ddp, theme: () => host.styling.theme });
    const load = options.load ?? (async () => review);
    const loadReview = jest.fn<LoadReview>(async (key, sha) => (options.failure ? err(options.failure) : ok(await load(key, sha))));
    const raw = honoFixture().raw;
    const readFile = jest.fn<ReadFile>(options.read ?? (async (_repo, _sha, path) => raw.get(path) ?? null));
    const navigator = createNavigator({ ddp: host.ddp, popover, changed: () => undefined, loadReview, readFile });
    const key = prKey(review.pr.ref);
    const index = () => boardIndexOf(key, review.pr.headSha, marked());
    if (options.panel !== false) navigator.set(index(), review);
    const pinNamed = (name: string) => present(review.pins.find((p) => p.name === name)).id;
    const card = (name: string) => present(host.elements.get(present(pinIds.get(pinNamed(name))))).rect;
    const since = (from: number) => host.calls.slice(from).map((c) => c.type);
    const nameNow = () => review.pins.find((p) => p.id === navigator.currentPin())?.name;
    const labelOf = (prefix: string) => present(marked().find((e) => e.mark.part === "label" && e.mark.link?.startsWith(prefix))).id;
    const shown = (): Placement => {
        const last = host.calls.findLast((c) => c.type === "command:dom:upsert-floating-element" || c.type === "command:dom:update-floating-element");
        const placements = last?.type === "command:dom:update-floating-element" ? host.requestsOf("command:dom:update-floating-element") : host.requestsOf("command:dom:upsert-floating-element");
        return present(placements.at(-1), "a placed popover");
    };
    return { review, plan, host, navigator, popover, pinIds, linkIds, index, markAt, pinNamed, card, since, nameNow, labelOf, shown, loadReview, readFile };
};

const childrenOf = (schema: DomElementSchema): DomElementSchema[] => ("children" in schema ? (schema.children ?? []) : []);
const child = (schema: DomElementSchema, i: number): DomElementSchema => present(childrenOf(schema)[i], `child ${i} of a ${schema.type}`);
/** View file's pane in a floating element's schema: inside the box that clips it to the usable view. */
const paneOf = (req: Placement) => child(req.schema, 0);
const pageOf = (req: Placement) => srcDocOf(req.schema);
/** The drag handle, then ✕, in the row over the page. */
const buttonsOf = (req: Placement) => childrenOf(child(paneOf(req), 0));
/** Where the pane's top-left shows on screen, and its scale: CSS scales it about its middle, so its translation makes up for that. */
const placed = (req: Placement) => {
    const styles = present(paneOf(req).styles, "the pane's styles");
    const [, tx, ty, scale] = present(/translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/.exec(present(styles.transform, "the pane's transform"))).map(Number);
    const [w, h] = [present(styles.width, "the pane's width")[0], present(styles.height, "the pane's height")[0]];
    return { x: req.position.x + tx + (w / 2) * (1 - scale), y: req.position.y + ty + (h / 2) * (1 - scale), scale, width: w, height: h };
};
/** The head line a View file page opens at: the row marked `focus`, null for a deleted line's. */
const focusedLine = (page: string | undefined): number | null => {
    const n = /<p class="[^"]*\bfocus\b[^"]*"><i>(\d*)<\/i>/.exec(page ?? "")?.[1];
    return n ? Number(n) : null;
};
const lastFlight = (host: ReturnType<typeof fakeHost>) => present(host.requestsOf("command:camera:fly-to-rect").at(-1), "a flight");
const pages = (host: ReturnType<typeof fakeHost>) => host.requestsOf("command:dom:upsert-floating-element").map(pageOf);

describe("stepping", () => {
    it("walks ten steps: the overview, the description, then the code from #dispatch(), never the unchanged caller", async () => {
        const { navigator, nameNow } = setup();
        expect([navigator.current(), navigator.total()]).toEqual([null, 10]);
        const visited: [number | null, string | undefined][] = [];
        for (let i = 0; i < 12; i++) {
            await navigator.next();
            visited.push([navigator.current(), nameNow()]);
        }
        expect(visited.slice(0, 10)).toEqual([
            [0, "The PR"],
            [1, "The PR"],
            [2, "#dispatch()"],
            [3, "#handleError()"],
            [4, "compose()"],
            [5, "toError()"],
            [6, "compose.test.ts"],
            [7, "hono-base.ts imports"],
            [8, "onError()"],
            [9, "hono.test.ts"],
        ]);
        expect(visited.slice(10)).toEqual([
            [9, "hono.test.ts"],
            [9, "hono.test.ts"],
        ]);
    });

    it("goes back from the first code card to the description, then the overview, and no further", async () => {
        const { navigator, pinNamed, nameNow } = setup();
        await navigator.focus(pinNamed("#dispatch()"));
        expect([navigator.current(), navigator.hasPrevious(), navigator.hasNext()]).toEqual([2, true, true]);
        await navigator.previous();
        expect([navigator.current(), nameNow(), navigator.hasPrevious()]).toEqual([1, "The PR", true]);
        await navigator.previous();
        expect([navigator.current(), nameNow(), navigator.hasPrevious(), navigator.hasNext()]).toEqual([0, "The PR", false, true]);
        await navigator.previous();
        expect(navigator.current()).toBe(0);
    });

    it("makes the overview step 1 from any card, the PR card current", async () => {
        const { navigator, pinNamed, nameNow } = setup();
        await navigator.focus(pinNamed("compose()"));
        await navigator.overview();
        expect([navigator.current(), nameNow(), navigator.hasPrevious()]).toEqual([0, "The PR", false]);
        await navigator.next();
        expect([navigator.current(), nameNow()]).toEqual([1, "The PR"]);
    });

    it("skips the description when the PR card is gone", async () => {
        const { navigator, host, pinIds, pinNamed, nameNow } = setup();
        host.remove(present(pinIds.get("pr")));
        expect(await navigator.refresh()).toEqual(ok(true));
        await navigator.overview();
        expect([navigator.current(), navigator.currentPin()]).toEqual([0, null]);
        await navigator.next();
        expect([navigator.current(), nameNow()]).toEqual([2, "#dispatch()"]);
        await navigator.previous();
        expect(navigator.current()).toBe(0);
        await navigator.focus(pinNamed("#dispatch()"));
        await navigator.description();
        expect(nameNow()).toBe("#dispatch()");
    });

    it("says when there is no step before or after, and skips cards deleted from the board", async () => {
        const { navigator, host, pinIds, pinNamed, nameNow } = setup();
        await navigator.focus("pr");
        expect([navigator.hasPrevious(), navigator.hasNext()]).toEqual([true, true]);
        await navigator.overview();
        expect([navigator.hasPrevious(), navigator.hasNext()]).toEqual([false, true]);
        await navigator.focus(pinNamed("hono.test.ts"));
        expect([navigator.hasPrevious(), navigator.hasNext()]).toEqual([true, false]);
        host.remove(present(pinIds.get(pinNamed("hono.test.ts"))));
        expect(await navigator.refresh()).toEqual(ok(true));
        await navigator.focus(pinNamed("onError()"));
        expect(navigator.hasNext()).toBe(false);
        host.remove(present(pinIds.get(pinNamed("#handleError()"))));
        await navigator.refresh();
        await navigator.focus(pinNamed("#dispatch()"));
        await navigator.next();
        expect(nameNow()).toBe("compose()");
    });

    it("goes from the unchanged caller to the first step after it in board order", async () => {
        const { navigator, pinNamed, nameNow } = setup();
        await navigator.focus(pinNamed("fetch()"));
        expect(navigator.current()).toBeNull();
        await navigator.next();
        expect(nameNow()).toBe("#dispatch()");
    });

    it("flies to each step and changes nothing on the board: no popover, no mark", async () => {
        const { navigator, host, since, nameNow, pinNamed } = setup();
        await navigator.focus(pinNamed("#dispatch()"));
        const before = host.calls.length;
        await navigator.next();
        const steps = since(before);
        expect(nameNow()).toBe("#handleError()");
        expect(steps).toContain("command:camera:fly-to-rect");
        expect(steps).not.toContain("command:dom:upsert-floating-element");
        expect(steps.filter((type) => /^command:scene:(add|update|create)-/.test(type))).toEqual([]);
    });

    it("clears Drawdy's selection before every move it makes, Next, Previous, a follow and the overview, and never on a plain card click", async () => {
        const { navigator, host, since, pinNamed, pinIds, card, labelOf } = setup();
        const moves: [string, () => Promise<unknown>][] = [
            ["next", () => navigator.next()],
            ["previous", () => navigator.previous()],
            ["overview", () => navigator.overview()],
            ["follow", () => navigator.click([labelOf("calls:src/hono-base.ts:411>src/compose.ts:18")], { x: 0, y: 0 })],
        ];
        await navigator.focus(pinNamed("#dispatch()"));
        for (const [name, move] of moves) {
            const before = host.calls.length;
            await move();
            const calls = since(before);
            const fly = calls.indexOf("command:camera:fly-to-rect");
            expect([name, calls.indexOf("command:scene:clear-selection") >= 0, calls.indexOf("command:scene:clear-selection") < fly]).toEqual([name, true, true]);
        }
        const before = host.calls.length;
        const r = card("compose()");
        await navigator.click([present(pinIds.get(pinNamed("compose()")))], { x: r.x + 40, y: r.y + 100 });
        expect(since(before)).not.toContain("command:scene:clear-selection");
    });
});

describe("clicks on the board", () => {
    it("make a card current with one read, without moving the camera or opening a popover", async () => {
        const { navigator, host, pinIds, pinNamed, card, since, nameNow } = setup();
        const before = host.calls.length;
        const r = card("#dispatch()");
        await navigator.click([present(pinIds.get(pinNamed("#dispatch()")))], { x: r.x + 200, y: r.y + rowMiddle(9) });
        expect(nameNow()).toBe("#dispatch()");
        expect(since(before)).toEqual(["command:scene:get-drawdy-elements"]);
    });

    it("prefer the card over a label, and a label over a string, at the same point", async () => {
        const { navigator, pinIds, pinNamed, linkIds, card, nameNow, labelOf } = setup();
        const r = card("toError()");
        const label = labelOf("calls:src/compose.ts:18");
        await navigator.click([present(linkIds.values().next().value), label, present(pinIds.get(pinNamed("toError()")))], { x: r.x + 20, y: r.y + 40 });
        expect(nameNow()).toBe("toError()");
        await navigator.focus(pinNamed("#dispatch()"));
        await navigator.click([present(linkIds.get("calls:src/hono-base.ts:411>src/hono-base.ts:405")), label], { x: 0, y: 0 });
        expect(nameNow()).toBe("toError()");
    });

    it("ignore a click in a string's box but away from its curve, and follow one on it", async () => {
        const { navigator, linkIds, pinNamed, host, nameNow } = setup();
        await navigator.focus(pinNamed("fetch()"));
        const id = present(linkIds.get(`context:ctx:src/hono-base.ts:484>src/hono-base.ts:411`));
        const path = host.pathOf(id);
        const box = { x: Math.min(...path.map((p) => p.x)), y: Math.min(...path.map((p) => p.y)) };
        await navigator.click([id], { x: box.x + 1, y: box.y + 1 });
        expect(nameNow()).toBe("fetch()");
        await navigator.click([id], path[30]);
        expect(nameNow()).toBe("#dispatch()");
    });

    it("follow a label from the current card to its far end, and back from there", async () => {
        const { navigator, pinNamed, nameNow, labelOf } = setup();
        const label = labelOf("calls:src/compose.ts:18");
        await navigator.focus(pinNamed("compose()"));
        await navigator.click([label], { x: 0, y: 0 });
        expect(nameNow()).toBe("toError()");
        await navigator.click([label], { x: 0, y: 0 });
        expect(nameNow()).toBe("compose()");
    });

    it("open View file from a fold row at its lines, right of the card from its top, clearing the selection, and keep the current card when it closes", async () => {
        const { navigator, pinIds, pinNamed, card, host, popover, plan, nameNow, shown, since } = setup();
        const r = card("compose()");
        const rows = present(plan.cards.get(pinNamed("compose()"))).rows;
        const fold = rows.findIndex((row) => row.kind === "fold");
        const before = host.calls.length;
        await navigator.click([present(pinIds.get(pinNamed("compose()")))], { x: r.x + 200, y: r.y + rowMiddle(fold) });
        expect(since(before)).toContain("command:scene:clear-selection");
        const open = shown();
        const right = host.camera.x + (r.x + r.width) * host.camera.zoom;
        const pane = placed(open);
        expect([pane.x, pane.y, pane.width, pane.scale]).toEqual([
            expect.closeTo(right + VIEW.pane.gap * host.camera.zoom, 1),
            expect.closeTo(host.camera.y + r.y * host.camera.zoom, 1),
            VIEW.pane.width,
            expect.closeTo(host.camera.zoom, 4),
        ]);
        // The camera put the pane's top under the toolbar, and the pane runs down to the screen's foot.
        expect(pane.y).toBeCloseTo(VIEW.toolbar + VIEW.margin, 1);
        expect(pane.height * pane.scale).toBeCloseTo(host.screen.height - VIEW.toolbar - 2 * VIEW.margin, 1);
        const row = rows[fold];
        expect(row.kind === "fold" && focusedLine(pageOf(open))).toBe(row.kind === "fold" && row.from);
        expect(popover.shown()?.pin).toBe(pinNamed("compose()"));
        await navigator.closePopover();
        expect(popover.shown()).toBeNull();
        expect(nameNow()).toBe("compose()");
    });

    it("close the pane on a click on another card, and keep it on a click on its own", async () => {
        const { navigator, pinIds, pinNamed, card, popover } = setup();
        await navigator.focus(pinNamed("compose()"));
        await navigator.viewFile();
        const own = card("compose()");
        await navigator.click([present(pinIds.get(pinNamed("compose()")))], { x: own.x + 20, y: own.y + 40 });
        expect(popover.shown()).not.toBeNull();
        const other = card("toError()");
        await navigator.click([present(pinIds.get(pinNamed("toError()")))], { x: other.x + 20, y: other.y + 40 });
        expect(popover.shown()).toBeNull();
    });

    it.each([
        ["Next", (navigator: Navigator) => navigator.next()],
        ["Previous", (navigator: Navigator) => navigator.previous()],
        ["a follow", (navigator: Navigator) => navigator.follow("calls:src/compose.ts:18>src/compose.ts:4")],
    ])("close the pane on %s", async (_, move) => {
        const { navigator, pinNamed, popover } = setup();
        await navigator.focus(pinNamed("compose()"));
        await navigator.viewFile();
        expect(popover.shown()).not.toBeNull();
        await move(navigator);
        expect(popover.shown()).toBeNull();
    });

    it("cost one read and nothing more for anything that isn't PR Blackboard's", async () => {
        const { navigator, host, since } = setup();
        const before = host.calls.length;
        expect(await navigator.click(["someone-elses-note"], { x: 0, y: 0 })).toEqual(ok(false));
        expect(since(before)).toEqual(["command:scene:get-drawdy-elements"]);
    });
});

describe("the board without the panel", () => {
    it("follows a label, flying the camera, from the marks alone: no review, no GitHub", async () => {
        const { navigator, host, since, pinNamed, labelOf, loadReview } = setup({ panel: false });
        const before = host.calls.length;
        await navigator.click([labelOf("calls:src/compose.ts:18")], { x: 0, y: 0 });
        expect(navigator.currentPin()).toBe(pinNamed("toError()"));
        expect(since(before)).toContain("command:camera:fly-to-rect");
        expect(since(before).filter((t) => t === "command:scene:get-drawdy-elements")).toHaveLength(2);
        expect(loadReview).not.toHaveBeenCalled();
    });

    it("finds a fold row from the card's mark, and loads the review only when View file opens, saying so meanwhile", async () => {
        const loading = deferred<Review>();
        const { navigator, pinIds, pinNamed, card, plan, host, loadReview, review } = setup({ panel: false, load: () => loading.promise });
        const r = card("compose()");
        const folds = foldsOf(present(plan.cards.get(pinNamed("compose()"))));
        const clicking = navigator.click([present(pinIds.get(pinNamed("compose()")))], { x: r.x + 100, y: r.y + folds[0][0] + 10 });
        // Long enough for the camera to fly to where the pane reads, and the page to open.
        await new Promise((done) => setTimeout(done, 900));
        expect(loadReview).toHaveBeenCalledTimes(1);
        expect(pages(host)[0]).toContain("Reading the PR…");
        loading.resolve(review);
        await clicking;
        expect(focusedLine(pages(host).at(-1))).toBe(folds[0][1]);
        expect(navigator.review()).toBe(review);
    });

    it.each([
        ["loads", false],
        ["fails", true],
    ])("leaves no popover open when the reader clicks another card while the review loads, and it %s", async (_, fails) => {
        const loading = gate();
        loading.close();
        const { navigator, pinIds, pinNamed, card, plan, popover } = setup({
            panel: false,
            load: async () => {
                await loading.pass();
                if (fails) throw new Error("offline");
                return hono();
            },
        });
        const r = card("compose()");
        const folds = foldsOf(present(plan.cards.get(pinNamed("compose()"))));
        const clicking = navigator.click([present(pinIds.get(pinNamed("compose()")))], { x: r.x + 100, y: r.y + folds[0][0] + 10 });
        await new Promise((done) => setTimeout(done, 20));
        const other = card("toError()");
        await navigator.click([present(pinIds.get(pinNamed("toError()")))], { x: other.x + 100, y: other.y + 30 });
        // The loading page's timer fires after the reader has moved on.
        await new Promise((done) => setTimeout(done, 600));
        loading.open();
        await clicking;
        await new Promise((done) => setTimeout(done, 20));
        expect(popover.shown()).toBeNull();
    });

    it("reads a click on a card drawn before its frame was lifted where Drawdy shows its rows, below the drag bar", async () => {
        const { navigator, pinIds, pinNamed, card, plan, host, markAt } = setup({ drawnBeforeLift: true });
        expect(markAt(present(pinIds.get(pinNamed("compose()")))).lifted).toBeUndefined();
        const r = card("compose()");
        const folds = foldsOf(present(plan.cards.get(pinNamed("compose()"))));
        await navigator.click([present(pinIds.get(pinNamed("compose()")))], { x: r.x + 100, y: r.y + DRAWDY_DRAG_BAR + folds[0][0] + 10 });
        expect(focusedLine(pages(host).at(-1))).toBe(folds[0][1]);
    });

    it("makes the PR card current on a click anywhere on it, and opens nothing: the card shows its whole description", async () => {
        const { navigator, host, pinIds, card, popover, since, markAt } = setup({ panel: false });
        const r = card("The PR");
        expect(markAt(present(pinIds.get("pr"))).folds).toBeUndefined();
        const before = host.calls.length;
        await navigator.click([present(pinIds.get("pr"))], { x: r.x + 100, y: r.y + r.height - 4 });
        expect([navigator.currentPin(), popover.shown()]).toEqual(["pr", null]);
        expect(since(before)).toEqual(["command:scene:get-drawdy-elements"]);
    });

    it("shows why the pane couldn't load the review as the panel says that failure, and logs it", async () => {
        const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
        const limited: Failure = { kind: "rate-limited", resetAt: null, token: "none" };
        const { navigator, pinIds, pinNamed, card, plan, shown } = setup({ panel: false, failure: limited });
        const r = card("compose()");
        const folds = foldsOf(present(plan.cards.get(pinNamed("compose()"))));
        await navigator.click([present(pinIds.get(pinNamed("compose()")))], { x: r.x + 100, y: r.y + folds[0][0] + 10 });
        expect(pageOf(shown())).toContain(sentenceOf(annotationOf(limited, { now: Date.now() })));
        expect(error.mock.calls).toEqual([["[pr-blackboard]", limited]]);
        error.mockRestore();
    });
});

describe("View file", () => {
    /** Where a card's `View file` row is, from its mark, as a click there arrives. */
    const fullRow = (env: ReturnType<typeof setup>, name: string) => {
        const id = present(env.pinIds.get(env.pinNamed(name)));
        const top = present(env.markAt(id).full);
        const r = env.card(name);
        return { id, at: { x: r.x + 200, y: r.y + top + 10 } };
    };
    const settle = (ms = 20) => new Promise((done) => setTimeout(done, ms));

    it("opens the card's whole file beside it, from the row its mark holds, at the card's first line, clearing the selection", async () => {
        const env = setup();
        const { navigator, host, since, readFile, review, shown, card, popover, nameNow } = env;
        const { id, at } = fullRow(env, "compose()");
        expect(at.y - card("compose()").y).toBe(present(env.markAt(id).height) - CARD.padBottom - CARD.row + 10);
        const before = host.calls.length;
        await navigator.click([id], at);
        expect(nameNow()).toBe("compose()");
        expect(readFile).toHaveBeenCalledWith(review.pr.headRepo, review.pr.headSha, "src/compose.ts", false);
        expect(since(before)).toContain("command:scene:clear-selection");
        const page = pageOf(shown());
        expect(page).toContain('<span class="dir">src/</span><span class="base">compose.ts</span>');
        expect(page).toContain("<i>77</i>");
        expect(page).toContain('<p class="own focus"><i>18</i>');
        // 24 right of the card, level with it, 720 wide, as tall as the screen allows under the toolbar.
        const r = card("compose()");
        const pane = placed(shown());
        expect([pane.x, pane.y, pane.width, pane.height]).toEqual([
            expect.closeTo(host.camera.x + (r.x + r.width + VIEW.pane.gap) * host.camera.zoom, 1),
            expect.closeTo(host.camera.y + r.y * host.camera.zoom, 1),
            VIEW.pane.width,
            expect.closeTo((host.screen.height - VIEW.toolbar - 2 * VIEW.margin) / host.camera.zoom, 1),
        ]);
        expect(buttonsOf(shown()).map((b) => b.domId)).toEqual([DRAG_HANDLE, CLOSE_BUTTON]);
        await navigator.closePopover();
        expect(popover.shown()).toBeNull();
    });

    it("opens from a fold row and from View file in one pane, which stays where it was dragged", async () => {
        const env = setup();
        const { navigator, popover, shown, card, plan, pinIds, pinNamed } = env;
        const r = card("compose()");
        const fold = present(plan.cards.get(pinNamed("compose()"))).rows.findIndex((row) => row.kind === "fold");
        await navigator.click([present(pinIds.get(pinNamed("compose()")))], { x: r.x + 200, y: r.y + rowMiddle(fold) });
        popover.drag({ type: "dragStart", domElementId: DRAG_HANDLE, position: { canvasSpace: { x: r.x + 900, y: r.y + 20 } } });
        popover.drag({ type: "dragEnd", domElementId: DRAG_HANDLE, position: { canvasSpace: { x: r.x + 800, y: r.y + 120 } } });
        await settle();
        const dragged = placed(shown());
        const row = present(plan.cards.get(pinNamed("compose()"))).rows[fold];
        expect(focusedLine(pageOf(shown()))).toBe(row.kind === "fold" ? row.from : -1);
        const { id, at } = fullRow(env, "compose()");
        await navigator.click([id], at);
        expect(focusedLine(pageOf(shown()))).toBe(18);
        expect([placed(shown()).x, placed(shown()).y]).toEqual([dragged.x, dragged.y]);
    });

    it("reads the review first without the panel, then the file, saying so while each takes a while", async () => {
        const review = deferred<Review>();
        const file = deferred<string>();
        const env = setup({ panel: false, load: () => review.promise, read: () => file.promise });
        const { navigator, host, readFile, loadReview, shown } = env;
        const { id, at } = fullRow(env, "compose()");
        const clicking = navigator.click([id], at);
        // Long enough for the camera to fly to where the pane reads, and the page to open.
        await settle(900);
        expect(loadReview).toHaveBeenCalledTimes(1);
        expect(pages(host).at(-1)).toContain("Reading the PR…");
        review.resolve(env.review);
        await settle(400);
        expect(readFile).toHaveBeenCalledTimes(1);
        expect(pages(host).at(-1)).toContain('<p class="note">Reading the file…</p>');
        file.resolve(present(honoFixture().raw.get("src/compose.ts")));
        await clicking;
        expect(pageOf(shown())).toContain("<i>77</i>");
    });

    it("shows the card's part of the diff when GitHub doesn't send the file, says why, and asks again on the next click", async () => {
        const env = setup({ read: async () => null });
        const { navigator, readFile, shown } = env;
        const { id, at } = fullRow(env, "toError()");
        await navigator.click([id], at);
        expect(pageOf(shown())).toContain("GitHub didn&#39;t send the whole file, so here is the card&#39;s part of it. Try again in a moment.");
        expect(pageOf(shown())).toContain('<div class="r focus add" data-at="4">');
        await navigator.click([id], at);
        expect(readFile).toHaveBeenCalledTimes(2);
    });

    it.each<[string, (env: ReturnType<typeof setup>) => Promise<unknown>]>([
        ["closes the pane", (env) => env.navigator.closePopover()],
        ["clicks another card", (env) => env.navigator.click([present(env.pinIds.get(env.pinNamed("toError()")))], { x: env.card("toError()").x + 20, y: env.card("toError()").y + 30 })],
        ["asks for the overview", (env) => env.navigator.overview()],
    ])("opens nothing when the reader %s while the file loads", async (_, act) => {
        const file = deferred<string>();
        const env = setup({ read: () => file.promise });
        const { id, at } = fullRow(env, "compose()");
        const clicking = env.navigator.click([id], at);
        await settle();
        await act(env);
        file.resolve(present(honoFixture().raw.get("src/compose.ts")));
        await clicking;
        await settle();
        expect(pages(env.host).some((page) => page.includes('<div class="lines"'))).toBe(false);
    });
});

describe("Description", () => {
    it("makes the PR card current and flies the camera to it, clearing the selection and closing the pane first", async () => {
        const { navigator, host, since, pinNamed, popover, card } = setup();
        await navigator.focus(pinNamed("compose()"));
        await navigator.viewFile();
        expect(popover.shown()).not.toBeNull();
        const before = host.calls.length;
        await navigator.description();
        const calls = since(before);
        expect([navigator.currentPin(), navigator.current(), popover.shown()]).toEqual(["pr", 1, null]);
        expect(calls.indexOf("command:scene:clear-selection")).toBeLessThan(calls.indexOf("command:camera:fly-to-rect"));
        // The camera shows the PR card whole, at zoom 0.8 to 1.
        const r = card("The PR");
        const { zoom } = host.camera;
        expect(zoom).toBeGreaterThanOrEqual(VIEW.minZoom);
        expect(-host.camera.y / zoom).toBeLessThanOrEqual(r.y - VIEW.toolbar / zoom + 0.01);
        expect(host.camera.x + (r.x + r.width) * zoom).toBeLessThanOrEqual(host.screen.width - VIEW.panel + 0.01);
        // Pressed again with the card in view: nothing moves.
        const again = host.calls.length;
        await navigator.description();
        expect(since(again)).not.toContain("command:camera:fly-to-rect");
    });
});

describe("the overview", () => {
    it("fits every code card from its own rect, not Drawdy's combined rect, which drops components' far edges", async () => {
        const { navigator, host, since, pinIds } = setup();
        const before = host.calls.length;
        await navigator.overview();
        expect(since(before)).not.toContain("command:scene:query-combined-rect");
        const flight = lastFlight(host);
        const cards = [...pinIds.values()].map((id) => present(host.elements.get(id)).rect);
        const right = Math.max(...cards.map((r) => r.x + r.width));
        const bottom = Math.max(...cards.map((r) => r.y + r.height));
        const usableRight = flight.rect.x + (host.screen.width - VIEW.panel) / flight.zoom;
        expect(right).toBeLessThanOrEqual(usableRight);
        expect(bottom).toBeLessThanOrEqual(flight.rect.y + flight.rect.height);
    });

    it("frames the PR card only down to the lowest code card, so a long description runs on below", async () => {
        const { navigator, host, pinIds } = setup();
        const pr = present(host.elements.get(present(pinIds.get("pr")))).rect;
        const code = [...pinIds].filter(([pin]) => pin !== "pr").map(([, id]) => present(host.elements.get(id)).rect);
        const lowest = Math.max(...code.map((r) => r.y + r.height));
        await navigator.overview();
        const whole = lastFlight(host);
        Object.assign(pr, { height: 20_000 });
        await navigator.overview();
        const tall = lastFlight(host);
        expect(tall).toEqual(whole);
        expect(tall.rect.y + tall.rect.height).toBeLessThan(pr.y + pr.height);
        expect(tall.rect.y + tall.rect.height).toBeGreaterThanOrEqual(lowest);
    });
});

describe("the pane on the board", () => {
    it("shows the file's header in the page, a drag handle and ✕ drawn over it, its frame in the theme Drawdy shows", async () => {
        const { navigator, pinNamed, host, shown } = setup();
        await navigator.focus(pinNamed("compose()"));
        await navigator.viewFile();
        const req = shown();
        // The box at the usable view's corner clips the pane, so it never covers Drawdy's toolbar or the panel.
        const clip = present(req.schema.styles, "the clip's styles");
        expect([req.position, clip.width, clip.height, clip.overflow, clip.pointerEvents]).toEqual([
            { x: 0, y: VIEW.toolbar },
            [host.screen.width - VIEW.panel, "px"],
            [host.screen.height - VIEW.toolbar, "px"],
            "hidden",
            "none",
        ]);
        const pane = paneOf(req);
        expect(childrenOf(pane).map((c) => c.type)).toEqual(["row", "iframe"]);
        expect(child(pane, 0).styles?.height).toEqual([0, "px"]);
        const buttons = buttonsOf(req);
        expect(buttons.map((b) => [b.domId, b.styles?.cursor])).toEqual([
            [DRAG_HANDLE, "grab"],
            [CLOSE_BUTTON, "pointer"],
        ]);
        expect(buttons[0].styles?.height).toEqual([VIEW.pane.header, "px"]);
        const page = pageOf(req);
        expect(page).toContain('<header><span class="path"><span class="dir">src/</span><span class="base">compose.ts</span>');
        expect(page).toContain(`padding-right: 56px`);
        // The page follows the reader's theme as the cards do; the frame around it is drawn in the one Drawdy shows, dark here.
        expect(host.styling.theme).toBe("dark");
        expect(page).toContain("color-scheme: light dark;");
        // Its 1 px frame is the cards' faintest ink, darker than their own frame, so a card under it never reads as more of the pane.
        expect([pane.styles?.backgroundColor, pane.styles?.borderColor, pane.styles?.borderWidth, pane.styles?.pointerEvents]).toEqual([PALETTES.dark.bg, PALETTES.dark.ink3, [1, "px"], "auto"]);
    });

    it("draws its frame again when the reader switches theme, the page kept, so its iframe doesn't reload", async () => {
        const { navigator, pinNamed, popover, host, shown } = setup();
        await navigator.focus(pinNamed("compose()"));
        await navigator.viewFile();
        const before = shown();
        host.styling = { ...host.styling, theme: "light" };
        popover.retheme();
        await new Promise((done) => setTimeout(done, 20));
        const after = shown();
        expect(after).not.toBe(before);
        expect([paneOf(after).styles?.backgroundColor, paneOf(after).styles?.borderColor]).toEqual([PALETTES.light.bg, PALETTES.light.ink3]);
        expect(pageOf(after)).toBe(pageOf(before));
        // Closed, a switch draws nothing.
        await navigator.closePopover();
        const calls = host.calls.length;
        popover.retheme();
        await new Promise((done) => setTimeout(done, 20));
        expect(host.calls.length).toBe(calls);
    });

    it("pans and zooms with the board: each camera move places it beside its card again, scaled by the zoom", async () => {
        const { navigator, pinNamed, popover, card, shown } = setup();
        await navigator.focus(pinNamed("compose()"));
        await navigator.viewFile();
        const r = card("compose()");
        for (const camera of [{ x: -1000, y: -200, zoom: 0.5 }, { x: 300, y: 40, zoom: 0.25 }]) {
            popover.follow(camera);
            await new Promise((done) => setTimeout(done, 20));
            const pane = placed(shown());
            expect([pane.x, pane.y, pane.scale]).toEqual([
                expect.closeTo(camera.x + (r.x + r.width + VIEW.pane.gap) * camera.zoom, 1),
                expect.closeTo(camera.y + r.y * camera.zoom, 1),
                expect.closeTo(camera.zoom, 4),
            ]);
        }
    });

    it("moves with a drag of its header, grabbing while it lasts, keeps the header where it can be grabbed again, and opens beside its card again", async () => {
        const { navigator, pinNamed, popover, card, shown, host } = setup();
        await navigator.focus(pinNamed("compose()"));
        await navigator.viewFile();
        const r = card("compose()");
        const { x, y, zoom } = host.camera;
        const at = (dx: number, dy: number) => ({ canvasSpace: { x: r.x + 900 + dx, y: r.y + 20 + dy } });
        const settle = () => new Promise((done) => setTimeout(done, 20));
        popover.drag({ type: "dragStart", domElementId: DRAG_HANDLE, position: at(0, 0) });
        popover.drag({ type: "dragging", domElementId: DRAG_HANDLE, position: at(-150, 90) });
        await settle();
        expect(buttonsOf(shown())[0].styles?.cursor).toBe("grabbing");
        expect([placed(shown()).x, placed(shown()).y]).toEqual([
            expect.closeTo(x + (r.x + r.width + VIEW.pane.gap - 150) * zoom, 1),
            expect.closeTo(y + (r.y + 90) * zoom, 1),
        ]);
        // Far up and left: the header stops under the toolbar, 120 px of it on screen.
        popover.drag({ type: "dragging", domElementId: DRAG_HANDLE, position: at(-50_000, -50_000) });
        popover.drag({ type: "dragEnd", domElementId: DRAG_HANDLE, position: at(-50_000, -50_000) });
        await settle();
        const kept = placed(shown());
        expect([kept.x, kept.y]).toEqual([expect.closeTo(120 - (VIEW.pane.width - VIEW.pane.close) * zoom, 1), expect.closeTo(VIEW.toolbar, 1)]);
        expect(buttonsOf(shown())[0].styles?.cursor).toBe("grab");
        // After the drop it moves with the board from where it was dropped.
        popover.follow({ x: x + 100, y, zoom });
        await settle();
        expect(placed(shown()).x).toBeCloseTo(kept.x + 100, 1);
        // Closed and opened again, it opens beside its card.
        await navigator.closePopover();
        await navigator.viewFile();
        expect(placed(shown()).x).toBeCloseTo(host.camera.x + (r.x + r.width + VIEW.pane.gap) * host.camera.zoom, 1);
    });

    it("first brings the camera to zoom 0.8 to 1 when it opens from a board zoomed out, then stays put while it opens", async () => {
        const { navigator, pinNamed, host, since } = setup();
        Object.assign(host.camera, { x: 0, y: 0, zoom: 0.3 });
        await navigator.focus(pinNamed("compose()"));
        const before = host.calls.length;
        await navigator.viewFile();
        const calls = since(before);
        expect(calls.indexOf("command:camera:fly-to-rect")).toBeLessThan(calls.indexOf("command:dom:upsert-floating-element"));
        expect(host.camera.zoom).toBeGreaterThanOrEqual(VIEW.minZoom);
        await navigator.closePopover();
        const again = host.calls.length;
        await navigator.viewFile();
        expect(since(again)).not.toContain("command:camera:fly-to-rect");
    });

    it("subscribes to camera moves only while the popover is open", async () => {
        const { navigator, host, pinNamed, since } = setup();
        await navigator.focus(pinNamed("compose()"));
        const before = host.calls.length;
        await navigator.viewFile();
        expect(since(before).filter((t) => t === "subscription:camera:moved-rapid")).toHaveLength(1);
        await navigator.viewFile();
        expect(since(before).filter((t) => t === "subscription:camera:moved-rapid")).toHaveLength(1);
        await navigator.closePopover();
        expect(since(before)).toContain("command:subscription:remove");
    });
});

describe("moving between boards", () => {
    it("never keeps one board's marks as another's index: a read the reader moved on from is dropped", async () => {
        const a = await reviewOf(honoFixture());
        const b: Review = { ...a, pr: { ...a.pr, ref: { ...a.pr.ref, number: 1 } } };
        const host = fakeHost();
        const elementsA = reviewElements(a, shiftPlan(planBoard(a), { x: 0, y: 0 }), idsFrom("a"));
        const elementsB = reviewElements(b, shiftPlan(planBoard(b), { x: 9000, y: 0 }), idsFrom("b"));
        host.add(...elementsA, ...elementsB);
        const [placedA, placedB] = [idsOf(elementsA), idsOf(elementsB)];
        const popover = createPopover({ ddp: host.ddp, theme: () => "dark" });
        const navigator = createNavigator({ ddp: host.ddp, popover, changed: () => undefined, loadReview: async () => ok(a), readFile: async () => null });
        const clickPrCard = (placed: typeof placedA) => {
            const id = present(placed.pinIds.get("pr"));
            const { x, y } = present(host.elements.get(id)).rect;
            return navigator.click([id], { x: x + 10, y: y + 10 });
        };
        await clickPrCard(placedA);
        // A's marks are read, and Drawdy answers that read late: meanwhile the reader clicks B's PR card.
        const release = host.holdNext("command:scene:get-drawdy-elements", (req) => !req.drawdyElementIds);
        const readingA = navigator.indexBoard();
        await clickPrCard(placedB);
        release();
        await readingA;
        expect(navigator.board()?.key).toBe("honojs/hono#1");
        await navigator.indexBoard();
        expect(navigator.cards()).toBe(placedB.pinIds.size);
        // Description flies to B's PR card, 9000 to the right of A's.
        await navigator.description();
        expect(lastFlight(host).rect.x).toBeGreaterThan(4500);
    });
});

describe("the navigator's moves, worked out", () => {
    const BOARD = { key: "honojs/hono#5513", sha: "head" };
    const pins = (...ids: string[]) => ({ pins: new Map(ids.map((id) => [id, { id: `e-${id}`, name: id, height: 0 }])) });

    it("keeps the review loaded when the reader switches to its own board at its head, and drops it for any other", () => {
        const review = hono();
        const own = { key: prKey(review.pr.ref), sha: review.pr.headSha };
        const on = { board: own, index: null, review };
        expect(switched(on, own)).toEqual({ board: own, index: null, review });
        expect(switched(on, { ...own, sha: "older" }).review).toBeNull();
        expect(switched(on, { ...own, key: "honojs/hono#1" }).review).toBeNull();
        expect(switched(null, own)).toEqual({ board: own, index: null, review: null });
    });

    it("puts the reader on a card the board or the review has, and nowhere for one neither has", () => {
        const on = { board: BOARD, index: { ...BOARD, ...pins("pr", "a"), links: new Map(), ids: new Set<string>() }, review: null };
        expect([onCard(on, "a"), onCard(on, "gone"), onCard(null, "a")]).toEqual([{ current: "a", overviewing: false }, null, null]);
    });

    it("makes the PR card current in the overview while it is on the board", () => {
        expect([overviewOf(pins("pr", "a")), overviewOf(pins("a"))]).toEqual([
            { current: "pr", overviewing: true },
            { current: null, overviewing: true },
        ]);
    });

    it("follows a link to its far end from the card the reader is on, else to the end it points to", () => {
        const link = { from: "a", to: "b" };
        expect([across(link, "a"), across(link, "b"), across(link, null)]).toEqual(["b", "a", "b"]);
    });

    it("keeps the reader's card current while it is on the board, and makes none current once it is deleted", () => {
        const at = { current: "a", overviewing: false };
        expect(keptOn(at, pins("a"))).toBe(at);
        expect(keptOn(at, pins("b"))).toEqual({ current: null, overviewing: false });
    });
});
