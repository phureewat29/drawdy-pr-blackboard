import { describe, expect, it } from "@jest/globals";
import { planBoard } from "../../lib/board/layout.ts";
import { idsOf } from "../../test/fake-host.ts";
import { excalidrawFixture, honoFixture, reviewOf } from "../../test/fixture.ts";
import { present } from "../../test/result.ts";
import { idsFrom, loaded } from "../../test/suite.ts";
import { crowded, mixedWidths, twoThreads } from "../../test/synthetic.ts";
import { DRAWDY_DRAG_BAR, isCardMark, markOf, reviewElements } from "./elements.ts";

describe.each([
    ["hono#5513", () => reviewOf(honoFixture())],
    ["two threads and a cycle", () => reviewOf(twoThreads())],
    ["a column of mixed widths", () => reviewOf(mixedWidths())],
    ["a 32-card board", () => reviewOf(crowded())],
    ["excalidraw#12237", () => reviewOf(excalidrawFixture())],
])("reviewElements on %s", (_, make) => {
    const board = loaded(async () => {
        const review = await make();
        return { review, plan: planBoard(review) };
    });

    it("binds every string to both cards with three bends (R1' through columns: one every 64 or so), no elbows and no roughness, after both cards in one call", () => {
        const { review, plan } = board();
        const elements = reviewElements(review, plan, idsFrom("e"));
        const { pinIds, linkIds } = idsOf(elements);
        const linkOf = new Map([...linkIds].map(([link, id]) => [id, link]));
        /** Where each card comes in the call: a string's cards come before it. */
        const cardAt = new Map(elements.flatMap((e, i): [string, number][] => (e.type === "component" ? [[e.drawdyElementId, i]] : [])));
        const before = (id: string | undefined, i: number) => (cardAt.get(present(id, "a bound card")) ?? Infinity) < i;
        const strings = elements.flatMap((e, i) => {
            if (e.type !== "arrow") return [];
            const link = present(linkOf.get(e.drawdyElementId), "the string's link");
            const planned = present(plan.strings.find((x) => x.link === link), `${link}'s planned string`);
            const bends = present(e.bend, `${link}'s bends`).length;
            return [{ link, bends: planned.route === "R1'" ? bends >= 3 : bends === 3, elbow: e.elbowRouting, rough: "roughness" in e, free: "from" in e && Boolean(e.from), bound: before(e.startBinding?.drawdyElementId, i) && before(e.endBinding?.drawdyElementId, i) }];
        });
        expect(strings.length).toBeGreaterThan(0);
        expect(strings).toEqual(strings.map(({ link }) => ({ link, bends: true, elbow: undefined, rough: false, free: false, bound: true })));
        expect([...pinIds.values()].every((id) => cardAt.has(id))).toBe(true);
        expect(elements.every((e) => e.type === "component" || e.type === "arrow" || e.type === "text" || e.type === "shape")).toBe(true);
        // Nothing is grouped: a click on a card selects that card alone.
        expect(elements.every((e) => !("groupId" in e))).toBe(true);
    });
});

describe("a file's frame", () => {
    it("comes first, under the cards: a thin rect with no fill, its path above the cards in mono, both marked with the file", async () => {
        const review = await reviewOf(twoThreads());
        const plan = planBoard(review);
        const elements = reviewElements(review, plan, idsFrom("e"));
        const files = elements.flatMap((e, i) => (e.meta?.prBlackboard?.part === "file" ? [{ e, i }] : []));
        const firstCard = elements.findIndex((e) => e.type === "component");
        expect(plan.frames.length).toBeGreaterThan(0);
        expect(files.length).toBe(2 * plan.frames.length);
        expect(files.every(({ i }) => i < firstCard)).toBe(true);
        const [rect, caption] = files.map(({ e }) => e);
        expect(rect).toMatchObject({ type: "shape", componentType: "rect", ...plan.frames[0].rect, fillColor: "transparent", strokeWidth: 1, roughness: 0, meta: { prBlackboard: { part: "file", path: plan.frames[0].path } } });
        expect(caption).toMatchObject({ type: "text", text: plan.frames[0].caption.text, fontFamily: "mono", meta: { prBlackboard: { part: "file", path: plan.frames[0].path } } });
    });
});

describe("a card's component", () => {
    const review = loaded(() => reviewOf(honoFixture()));

    it("lifts its page's frame over Drawdy's drag bar, which the card's box clips, so the page fills the card where the click grid has its rows", () => {
        const elements = reviewElements(review(), planBoard(review()), idsFrom("e"));
        const cards = elements.flatMap((e) => (e.type === "component" ? [e] : []));
        expect(cards.length).toBeGreaterThan(0);
        const framesOf = cards.map((e) => {
            const box = e.schema;
            const frame = "children" in box ? box.children?.[0] : undefined;
            const border = box.styles?.borderWidth?.[0] ?? 0;
            return [box.styles?.overflow, frame?.type, frame?.styles?.height, frame?.styles?.transform, e.height, border];
        });
        expect(framesOf).toEqual(framesOf.map(([, , , , height, border]) => ["hidden", "iframe", [Number(height) - 2 * Number(border) + DRAWDY_DRAG_BAR, "px"], `translateY(-${DRAWDY_DRAG_BAR}px)`, height, border]));
        const lifted = cards.map((e) => {
            const mark = markOf(e.meta);
            return mark !== null && isCardMark(mark) && mark.lifted === true;
        });
        expect(lifted).toEqual(cards.map(() => true));
    });
});
