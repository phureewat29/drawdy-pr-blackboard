import { describe, expect, it } from "@jest/globals";
import { present } from "../../test/result.ts";
import { loaded } from "../../test/suite.ts";
import { getOrThrow, groupToMap } from "../core/maps.ts";
import { excalidrawFixture, honoFixture, reviewOf } from "../../test/fixture.ts";
import { crowded, mixedWidths, syntheticPr, twoThreads } from "../../test/synthetic.ts";
import { distanceToPath, nearRun, pathHits, stringPath } from "./curve.ts";
import { planBoard, shiftPlan, type BoardPlan, type PlannedString } from "./layout.ts";
import { inflate, overlaps, type Point, type Rect } from "../core/geometry.ts";
import { stepsOf } from "./steps.ts";
import { crossingsAmong, hooks, stringCrossings, throughBends } from "./layout/bends.ts";
import { LAYOUT } from "./layout/measures.ts";
import { textRect } from "./layout/labels.ts";
import type { Pin, Review } from "./review.ts";
import { STRING_COLOURS, STRING_TEXT } from "./palette.ts";
import { countBy, uniq } from "../../vendor/es-toolkit.ts";

// Just under the clearance, so boxes exactly 8 apart pass.
const NEAR = LAYOUT.clearance - 0.01;
const sagOf = (length: number) => Math.min(48, Math.max(20, length * 0.08));

const boards = (): [string, () => Promise<Review>][] => [
    ["hono#5513", () => reviewOf(honoFixture())],
    ["two threads and a cycle", () => reviewOf(twoThreads())],
    ["a column of mixed widths", () => reviewOf(mixedWidths())],
    ["a full board", () => reviewOf(crowded())],
    ["excalidraw#12237", () => reviewOf(excalidrawFixture())],
];

const boxesOf = (plan: BoardPlan): { what: string; rect: Rect; pin: string | null }[] => [
    ...plan.strings.filter((s) => s.label).map((s) => ({ what: `label ${s.link}`, rect: textRect(present(s.label)), pin: null })),
    ...[...plan.pins].map(([id, rect]) => ({ what: `card ${id}`, rect, pin: id })),
];

describe.each(boards())("planBoard on %s", (_, make) => {
    const board = loaded(async () => {
        const review = await make();
        return { review, plan: planBoard(review) };
    });

    it("keeps cards and labels 8 apart", () => {
        const { plan } = board();
        const boxes = boxesOf(plan);
        const clashes = boxes.flatMap((a, i) => boxes.slice(i + 1).flatMap((b) => (overlaps(inflate(a.rect, NEAR), b.rect) ? [`${a.what} × ${b.what}`] : [])));
        expect(clashes).toEqual([]);
    });

    it("draws each string as the curve Drawdy draws, 8 clear of every card and label but its own two cards, with no hooks", () => {
        const { plan } = board();
        const boxes = boxesOf(plan);
        const others = (s: PlannedString) => boxes.filter((b) => b.pin !== s.from.pin && b.pin !== s.to.pin && b.what !== `label ${s.link}`);
        expect(plan.strings.map((s) => s.path)).toEqual(plan.strings.map((s) => stringPath(s.start, s.bend, s.end)));
        expect(plan.strings.map((s) => [s.link, others(s).filter((b) => pathHits(s.path, inflate(b.rect, NEAR))).map((b) => b.what)])).toEqual(plan.strings.map((s) => [s.link, []]));
        expect(plan.strings.map((s) => [s.link, s.route, hooks(s.route, s.path, s.start, s.end)])).toEqual(plan.strings.map((s) => [s.link, s.route, false]));
    });

    it("never runs a string along any edge of a card, closer than 24 for 120 or more, where it would read as the card's border", () => {
        const { plan } = board();
        const edgesOf = (r: Rect): [Point, Point][] => {
            const [x0, y0, x1, y1] = [r.x, r.y, r.x + r.width, r.y + r.height];
            return [
                [{ x: x0, y: y0 }, { x: x0, y: y1 }],
                [{ x: x1, y: y0 }, { x: x1, y: y1 }],
                [{ x: x0, y: y0 }, { x: x1, y: y0 }],
                [{ x: x0, y: y1 }, { x: x1, y: y1 }],
            ];
        };
        const along = plan.strings.flatMap((s) => [...plan.pins].flatMap(([id, r]) => edgesOf(r).flatMap((edge) => (nearRun(s.path, edge, 24) < 120 ? [] : [[s.link, id]]))));
        expect(along).toEqual([]);
    });

    it("puts each label beside a bend between two other bends, the middle one of three, clear of the string, and of every other string by 8", () => {
        const { plan } = board();
        const placed = plan.strings
            .filter((x) => x.label)
            .map((s) => {
                const r = textRect(present(s.label));
                const middle = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
                const inner = s.bend.slice(1, -1);
                const beside = Math.min(...inner.map((b) => Math.hypot(middle.x - b.x, middle.y - b.y))) < r.width / 2 + 40;
                return [s.link, beside, pathHits(s.path, r), plan.strings.filter((o) => o !== s && pathHits(o.path, inflate(r, NEAR))).map((o) => o.link)];
            });
        expect(placed).toEqual(placed.map(([link]) => [link, true, false, []]));
    });

    it("gives each band's entries the band's top, stacked 48 apart (58 on a roomier board) when there are several", () => {
        const { review, plan } = board();
        const stacks: number[] = [LAYOUT.stack, ...LAYOUT.roomier.map((r) => r.stack)];
        const entries = review.bands.flatMap((band, b) => {
            const flow = review.pins.filter((p) => p.band === b && p.lane === "flow" && p.kind !== "context").map((p) => getOrThrow(plan.pins, p.id));
            const top = Math.min(...flow.map((r) => r.y));
            const stacked = (entry: string) => {
                const r = getOrThrow(plan.pins, entry);
                const above = flow.filter((o) => o.x === r.x && o.y < r.y);
                return r.y === top || above.some((o) => stacks.includes(r.y - (o.y + o.height)));
            };
            return [[band.entries[0], "at the top", Object.is(getOrThrow(plan.pins, band.entries[0]).y, top)], ...band.entries.map((entry) => [entry, "stacked", stacked(entry)])];
        });
        expect(entries).toEqual(entries.map(([entry, what]) => [entry, what, true]));
    });

    it("moves right, or down a column, within a band; left only at a line break", () => {
        const { review, plan } = board();
        const flow = stepsOf(review).map((id) => present(review.pins.find((p) => p.id === id))).filter((p) => p.lane === "flow");
        const moves = flow.slice(1).flatMap((pin, i) => {
            const before = flow[i];
            if (before.band !== pin.band) return [];
            const a = getOrThrow(plan.pins, before.id);
            const b = getOrThrow(plan.pins, pin.id);
            const rightOf = b.x >= a.x + a.width;
            const belowInColumn = b.x === a.x && b.y > a.y;
            return [[before.name, pin.name, rightOf || belowInColumn]];
        });
        expect(moves).toEqual(moves.map(([from, to]) => [from, to, true]));
    });

    it("draws a string from the row under only to a card above its own card, overlapping it in x", () => {
        const { review, plan } = board();
        const pinRect = (id: string) => getOrThrow(plan.pins, id);
        const rising = plan.strings
            .filter((x) => present(review.pins.find((p) => p.id === x.from.pin)).lane === "under")
            .map((s) => {
                const [a, b] = [pinRect(s.from.pin), pinRect(s.to.pin)];
                return [s.link, a.x < b.x + b.width && b.x < a.x + a.width];
            });
        expect(rising).toEqual(rising.map(([link]) => [link, true]));
    });

    it("ties every card in the row under a band to the board with at least one string, or to a thread of its file alone", () => {
        const { review, plan } = board();
        const under = review.pins.filter((x) => x.lane === "under");
        const ownThread = (p: Pin) => review.pins.filter((x) => x.lane === "flow" && x.band === p.band && x.kind !== "pr").every((x) => x.path === p.path);
        expect(under.map((p) => [p.name, plan.strings.some((s) => s.from.pin === p.id) || ownThread(p)])).toEqual(under.map((p) => [p.name, true]));
    });

    it("frames a file round all its cards and no other, frames apart, each with its path above the cards clear of every label", () => {
        const { review, plan } = board();
        const pathOf = (id: string) => present(review.pins.find((p) => p.id === id)).path;
        const problems = plan.frames.flatMap((f) => {
            const inside = [...plan.pins].filter(([, r]) => overlaps(f.rect, r)).map(([id]) => id);
            const own = review.pins.filter((p) => p.path === f.path).map((p) => p.id);
            const labels = plan.strings.filter((s) => s.label && overlaps(inflate(textRect(present(s.label)), NEAR), textRect(f.caption)));
            return [
                ...(own.length < 2 ? [`${f.path}: one card`] : []),
                ...inside.filter((id) => pathOf(id) !== f.path).map((id) => `${f.path} holds ${id}`),
                ...own.filter((id) => !inside.includes(id)).map((id) => `${f.path} leaves out ${id}`),
                ...plan.frames.filter((g) => g !== f && overlaps(g.rect, f.rect)).map((g) => `${f.path} meets ${g.path}`),
                ...labels.map((s) => `${f.path}'s path under ${s.link}'s label`),
                ...(f.caption.text.endsWith(present(f.path.split("/").at(-1))) ? [] : [`${f.path}'s path cut to ${f.caption.text}`]),
            ];
        });
        expect(problems).toEqual([]);
    });

    it("colours strings from one card alike, and strings from two cards apart where they cross, meet or run close, while the palette lasts", () => {
        const { plan } = board();
        const byCard = new Map([...groupToMap(plan.strings, (s) => s.from.pin)].map(([pin, from]) => [pin, new Set(from.map((s) => s.style.color))]));
        expect([...byCard.values()].every((c) => c.size === 1)).toBe(true);
        if (byCard.size <= STRING_COLOURS.length) {
            const clash = plan.strings.flatMap((a, i) => plan.strings.slice(i + 1).filter((b) => a.from.pin !== b.from.pin && a.style.color === b.style.color && stringCrossings(a, b) > 0));
            expect(clash).toEqual([]);
        }
    });

    it("joins strings only at a shared end: into one edge of a card at one point, out of one row at one point", () => {
        const { plan } = board();
        const key = (p: Point) => `${Math.round(p.x)},${Math.round(p.y)}`;
        const side = ({ to }: PlannedString) => {
            if (to.anchorX === 0) return "left";
            if (to.anchorX === 1) return "right";
            return to.anchorY === 0 ? "top" : "bottom";
        };
        const ends = [...groupToMap(plan.strings, (s) => `${s.to.pin}:${side(s)}`)].map(([edge, into]) => [edge, new Set(into.map((s) => key(s.end)))] as const);
        expect(ends.filter(([, points]) => points.size > 1)).toEqual([]);
    });
});

describe("planBoard on hono#5513", () => {
    const board = loaded(async () => {
        const review = await reviewOf(honoFixture());
        return { review, plan: planBoard(review) };
    });
    const at = (name: string) => getOrThrow(board().plan.pins, present(board().review.pins.find((p) => p.name === name)).id);
    const stringOf = (kind: string) => board().plan.strings.filter((s) => s.kind === kind);

    it("draws nine of its ten links, four calls, the unchanged caller, three tests and one imports, each labelled with one word where it clears", () => {
        const { plan } = board();
        expect(plan.strings.map((s) => `${s.kind}:${s.label?.text}`).sort()).toEqual(
            ["calls:calls", "calls:calls", "calls:calls", "calls:calls", "context:calls", "tests:tests", "tests:tests", "tests:undefined", "imports:imports"].sort()
        );
        // hono.test.ts's dashed string climbs to fetch() at the band's top, past the band's strings, where its word clears nowhere.
        expect(present(plan.strings.find((s) => !s.label)).link).toBe("tests:test:src/hono.test.ts>ctx:src/hono-base.ts:484");
        // The imports card's second link, up to compose(), finds no route clear of compose.test.ts: the panel lists it.
        expect(plan.undrawn).toEqual(["imports:file:src/hono-base.ts>src/compose.ts:18"]);
        expect(plan.strings.map((s) => s.route).sort()).toEqual(["R1", "R1", "R1", "R1", "R1", "R2", "R2", "R2", "R3"]);
    });

    it("hangs the imports card in the row under, as near the mean of compose() and toError(), which line 7 imports, as compose.test.ts leaves room, with a string up to the middle of toError()'s bottom", () => {
        const imports = at("hono-base.ts imports");
        const toError = at("toError()");
        const test = at("compose.test.ts");
        expect(imports.x).toBe(test.x + test.width + LAYOUT.stack);
        expect(imports.x).toBeLessThan(toError.x + toError.width / 2);
        expect(imports.y).toBe(test.y);
        const up = stringOf("imports")[0];
        expect([up.start.y, up.end.y, up.to.anchorX, up.to.anchorY]).toEqual([imports.y, toError.y + toError.height, 0.5, 1]);
    });

    it("places every card where the spec says, within 8", () => {
        const { review, plan } = board();
        const rects = Object.fromEntries([...plan.pins].map(([id, r]) => [present(review.pins.find((p) => p.id === id)).name, [r.x, r.y, r.width]]));
        const spec: Record<string, number[]> = {
            "The PR": [0, 0, 640],
            "fetch()": [800, 0, 673],
            "#dispatch()": [1633, 0, 810],
            "#handleError()": [2603, 218, 726],
            "compose()": [2603, 534, 726],
            "toError()": [3489, 356, 880],
            "compose.test.ts": [2622, 1014, 688],
            "hono-base.ts imports": [3358, 1014, 574],
            "onError()": [800, 1358, 880],
            "hono.test.ts": [1840, 1358, 863],
        };
        const cards = Object.entries(spec);
        expect(cards.map(([name]) => [name, rects[name]])).toEqual(cards.map(([name, want]) => [name, rects[name].every((v, i) => Math.abs(v - want[i]) <= 8) ? rects[name] : want]));
        expect(at("The PR").height).toBe(779);
        expect([plan.bounds.width, plan.bounds.height]).toEqual([4369, 1586]);
    });

    it("stands the PR card alone in the first column, the code 160 right of it, the unchanged caller at the band's top, stacks cards 48 apart and columns 160 apart", () => {
        expect([at("The PR").x, at("The PR").y]).toEqual([0, 0]);
        expect(at("fetch()").x).toBe(at("The PR").x + at("The PR").width + LAYOUT.columnGap);
        expect([at("fetch()").y, at("#dispatch()").y]).toEqual([0, 0]);
        expect(at("compose()").y - (at("#handleError()").y + at("#handleError()").height)).toBe(LAYOUT.stack);
        expect(at("#dispatch()").x - (at("fetch()").x + at("fetch()").width)).toBe(LAYOUT.columnGap);
        expect(at("#handleError()").x - (at("#dispatch()").x + at("#dispatch()").width)).toBe(LAYOUT.columnGap);
        expect(at("compose()").width).toBe(at("#handleError()").width);
    });

    it("puts hono.test.ts right after onError() in the bottom row, a flat string between them, sagging like string", () => {
        const flat = present(stringOf("tests").find((s) => s.route === "R3"));
        expect([flat.start.x, flat.start.y]).toEqual([at("hono.test.ts").x, at("hono.test.ts").y + 28]);
        expect([flat.end.x, flat.end.y]).toEqual([at("onError()").x + at("onError()").width, at("onError()").y + 28]);
        expect(flat.bend[1].y - flat.start.y).toBeCloseTo(sagOf(at("hono.test.ts").x - (at("onError()").x + at("onError()").width)), 5);
    });

    it("leaves each call string from the row that makes the call, and ends it at the target's header, sagging like string", () => {
        const { plan } = board();
        const dispatch = at("#dispatch()");
        const compose = at("compose()");
        const s = present(plan.strings.find((x) => x.link === "calls:src/hono-base.ts:411>src/compose.ts:18"));
        expect(s.start.x).toBe(dispatch.x + dispatch.width);
        expect([s.end.x, s.end.y]).toEqual([compose.x, compose.y + 28]);
        const d = { x: s.end.x - s.start.x, y: s.end.y - s.start.y };
        const sag = sagOf(Math.hypot(d.x, d.y));
        // Straight from end to end, hanging 3/4 of the sag at the outer bends and all of it in the middle.
        expect(s.bend.map((b) => b.x)).toEqual([0.25, 0.5, 0.75].map((t) => s.start.x + d.x * t));
        [0.75, 1, 0.75].forEach((hang, i) => expect(s.bend[i].y - (s.start.y + d.y * [0.25, 0.5, 0.75][i])).toBeCloseTo(sag * hang));
    });

    it("lines the code's column 0 up 160 right of the PR card, #handleError() above compose() by call row, and toError() with #handleError()", () => {
        const { review, plan } = board();
        expect([at("fetch()").x, at("onError()").x]).toEqual([800, 800]);
        expect(at("#handleError()").y).toBeLessThan(at("compose()").y);
        expect(at("toError()").y).toBe(at("#handleError()").y + 56 + 5 * 20 + 10 - 28);
        expect(at("compose.test.ts").y).toBeGreaterThan(at("compose()").y + at("compose()").height);
        expect(plan.order).toEqual(["pr", "ctx:src/hono-base.ts:484", ...stepsOf(review)]);
    });

    it("dashes the strings into and out of the unchanged caller, and colours strings apart, not by kind", () => {
        const { plan } = board();
        expect(plan.strings.filter((s) => s.style.dash === "dashed").map((s) => s.link)).toEqual([
            "context:ctx:src/hono-base.ts:484>src/hono-base.ts:411",
            "tests:test:src/hono.test.ts>ctx:src/hono-base.ts:484",
        ]);
        expect(plan.strings.every((s) => STRING_COLOURS[s.colour] === s.style.color)).toBe(true);
    });

    it("keeps each label beside its string after compose() moves by 200: a drag moves only the ends, and the curve keeps its middle bend", () => {
        const { plan } = board();
        const moved = (p: Point, on: boolean) => (on ? { x: p.x + 200, y: p.y } : p);
        const kept = plan.strings
            .filter((x) => x.label && (x.from.pin === "src/compose.ts:18" || x.to.pin === "src/compose.ts:18"))
            .map((s) => {
                const start = moved(s.start, s.from.pin === "src/compose.ts:18");
                const end = moved(s.end, s.to.pin === "src/compose.ts:18");
                // As Drawdy keeps them: [start, end, ...bend], drawn through [start, ...bend, end].
                const points = [start, end, ...s.bend];
                const path = stringPath(points[0], points.slice(2), points[1]);
                const r = textRect(present(s.label));
                return [s.link, distanceToPath(s.bend[1], path) < 0.001, pathHits(path, r), distanceToPath({ x: r.x + r.width / 2, y: r.y + r.height / 2 }, path) < r.width / 2 + 30];
            });
        expect(kept).toEqual(kept.map(([link]) => [link, true, false, true]));
    });

    it("moves as one block", () => {
        const { plan } = board();
        const moved = shiftPlan(plan, { x: 5000, y: -200 });
        expect(moved.bounds).toMatchObject({ x: 5000, y: -200, width: plan.bounds.width });
        expect(getOrThrow(moved.pins, "pr").x - moved.bounds.x).toBe(getOrThrow(plan.pins, "pr").x - plan.bounds.x);
        expect(moved.strings[0].bend[1].x - moved.bounds.x).toBe(plan.strings[0].bend[1].x - plan.bounds.x);
        expect(moved.strings[0].path[7].y - moved.bounds.y).toBeCloseTo(plan.strings[0].path[7].y - plan.bounds.y);
    });
});

describe("planBoard around a tall PR card", () => {
    it("moves no code card for a long description: the PR card grows down its own column", async () => {
        const review = await reviewOf(honoFixture());
        const body = Array.from({ length: 5 }, (_, i) => `## Part ${i + 1}\n\n${review.pr.body}`).join("\n\n");
        const tall = planBoard({ ...review, pr: { ...review.pr, body } });
        const plan = planBoard(review);
        expect(getOrThrow(tall.pins, "pr").height).toBeGreaterThan(3000);
        const code = (p: BoardPlan) => [...p.pins].filter(([id]) => id !== "pr");
        expect(code(tall)).toEqual(code(plan));
        expect(tall.strings.map((s) => s.path)).toEqual(plan.strings.map((s) => s.path));
    });
});

describe("planBoard from the row under, a card with no other string", () => {
    it("keeps the card's shortest sideways link that routes, so a card with links never stands alone", async () => {
        const review = await reviewOf(
            syntheticPr("feat: a chain tested twice", [
                {
                    path: "src/chain.ts",
                    functions: [
                        { name: "first", calls: ["second"], change: "changed" },
                        { name: "second", calls: ["third"], change: "changed" },
                        { name: "third", change: "changed" },
                    ],
                },
                { path: "test/a.test.ts", tests: ["first"] },
                { path: "test/b.test.ts", tests: ["first"] },
            ])
        );
        const plan = planBoard(review);
        const rect = (name: string) => getOrThrow(plan.pins, present(review.pins.find((p) => p.name === name)).id);
        // b.test.ts stands right of a.test.ts, clear of first() in x: its one link runs sideways, and still gets its string.
        expect(rect("b.test.ts").x).toBeGreaterThan(rect("first()").x + rect("first()").width);
        const name = (id: string) => present(review.pins.find((p) => p.id === id)).name;
        expect(plan.strings.filter((s) => s.kind === "tests").map((s) => `${name(s.from.pin)} → ${name(s.to.pin)}`).sort()).toEqual(["a.test.ts → first()", "b.test.ts → first()"]);
        expect(plan.undrawn).toEqual([]);
    });
});

describe("planBoard on two threads and a cycle", () => {
    it("draws the padCells() → formatRows() cycle back over both cards", async () => {
        const review = await reviewOf(twoThreads());
        const plan = planBoard(review);
        const back = present(plan.strings.find((s) => s.link.includes("render.ts") && s.route === "R4"));
        const from = getOrThrow(plan.pins, back.from.pin);
        const to = getOrThrow(plan.pins, back.to.pin);
        expect([back.from.anchorY, back.to.anchorY]).toEqual([0, 0]);
        expect(Math.max(...back.bend.map((p) => p.y))).toBeLessThan(Math.min(from.y, to.y));
    });
});

describe("planBoard on excalidraw#12237", () => {
    const board = loaded(async () => {
        const review = await reviewOf(excalidrawFixture());
        return { review, plan: planBoard(review) };
    });
    const count = (paths: Pick<PlannedString, "start" | "end" | "path">[]) => crossingsAmong(paths, stringCrossings);

    it("crosses its strings no more often than straight lines between the same ends would", () => {
        const { plan } = board();
        const straight = plan.strings.map((s) => ({ start: s.start, end: s.end, path: [s.start, s.end] }));
        expect(count(plan.strings)).toBeLessThanOrEqual(count(straight));
    });

    it("draws at most the nearest three strings of a kind into one card, lists every link it leaves off, and finds no route for at most 1 in 4", () => {
        const { review, plan } = board();
        expect(plan.strings.length + plan.undrawn.length).toBe(review.links.length);
        const into = countBy(plan.strings, (s) => `${s.to.pin} ${s.kind}`);
        expect(Math.max(...Object.values(into))).toBeLessThanOrEqual(LAYOUT.fanIn);
        // All 57 cards are on the board: 18 of its 74 strings found no route, besides those past a card's three.
        const kinds = countBy(review.links, (l) => `${l.to} ${l.kind}`);
        const unrouted = review.links.filter((l) => plan.undrawn.includes(l.id) && kinds[`${l.to} ${l.kind}`] <= LAYOUT.fanIn);
        expect(unrouted.length * 4).toBeLessThanOrEqual(review.links.length);
    });

    it("keeps its column gaps at 240 at most, and labels at least 3 strings in 4", () => {
        const { review, plan } = board();
        const xs = uniq(review.pins.filter((p) => p.lane === "flow").map((p) => getOrThrow(plan.pins, p.id).x)).sort((a, b) => a - b);
        const gaps = xs.slice(1).map((x, i) => x - Math.max(...[...plan.pins.values()].filter((r) => r.x === xs[i]).map((r) => r.x + r.width)));
        expect(Math.max(...gaps)).toBeLessThanOrEqual(240);
        expect(plan.strings.filter((s) => s.label).length * 4).toBeGreaterThanOrEqual(plan.strings.length * 3);
    });

    it("runs a string through a column flat along a gap between two cards", () => {
        const { plan } = board();
        const through = plan.strings.filter((s) => s.route === "R1'");
        expect(through.length).toBeGreaterThan(0);
        const even = through.map((s) => {
            const steps = s.bend.slice(1).map((b, i) => Math.hypot(b.x - s.bend[i].x, b.y - s.bend[i].y));
            return [s.link, Math.max(...steps) / Math.min(...steps) < 1.6];
        });
        expect(even).toEqual(through.map((s) => [s.link, true]));
    });
});

describe("string colours as panel text", () => {
    // WCAG 2's contrast ratio.
    const contrast = (a: string, b: string) => {
        const luminance = (hex: string) => {
            const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
            return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
        };
        const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
        return (hi + 0.05) / (lo + 0.05);
    };

    it("read 4.6:1 or more on the panel in its theme, one for each string colour, in its order", () => {
        const panel = { light: "#ffffff", dark: "#27272a" } as const;
        const themes = ["light", "dark"] as const;
        expect(themes.map((theme) => STRING_TEXT[theme].length)).toEqual(themes.map(() => STRING_COLOURS.length));
        const read = themes.flatMap((theme) => STRING_TEXT[theme].map((colour) => [theme, colour, contrast(colour, panel[theme]) >= 4.6]));
        expect(read).toEqual(read.map(([theme, colour]) => [theme, colour, true]));
        expect(STRING_TEXT.dark[4]).toBe(STRING_COLOURS[4].toLowerCase());
        expect(STRING_TEXT.dark[5]).toBe(STRING_COLOURS[5]);
    });
});

describe("throughBends", () => {
    it("runs level along each column's lane and eases between, with bends evenly spaced", () => {
        const bends = throughBends({ x: 0, y: 0 }, { x: 2000, y: 300 }, [{ lo: 400, hi: 1200, y: 500 }]);
        const inLane = bends.filter((b) => b.x >= 400 && b.x <= 1200);
        expect(inLane.length).toBeGreaterThan(5);
        expect(inLane.every((b) => Math.abs(b.y - 500) < 0.001)).toBe(true);
        const path = stringPath({ x: 0, y: 0 }, bends, { x: 2000, y: 300 });
        expect(path.filter((p) => p.x >= 400 && p.x <= 1200).every((p) => Math.abs(p.y - 500) < 4)).toBe(true);
    });
});

describe("planBoard from the row under", () => {
    it("leaves a test's string to a card not above it to the panel: it would cross the board sideways", async () => {
        const chain = syntheticPr("feat: a chain and its tests", [
            {
                path: "src/chain.ts",
                functions: [
                    { name: "first", calls: ["second"], change: "changed" },
                    { name: "second", calls: ["third"], change: "changed" },
                    { name: "third", calls: ["fourth"], change: "changed" },
                    { name: "fourth", change: "changed" },
                ],
            },
            { path: "test/chain.test.ts", tests: ["first", "fourth"] },
            { path: "test/second.test.ts", tests: ["second"] },
        ]);
        const review = await reviewOf(chain);
        const plan = planBoard(review);
        const name = (id: string) => present(review.pins.find((p) => p.id === id)).name;
        const said = (ids: readonly string[]) => ids.map((id) => present(review.links.find((l) => l.id === id))).map((l) => `${l.kind} ${name(l.from)} → ${name(l.to)}`);
        expect(review.pins.filter((p) => p.lane === "under").map((p) => p.name)).toEqual(["chain.test.ts", "second.test.ts"]);
        expect(said(plan.strings.map((s) => s.link)).sort()).toEqual(["calls first() → second()", "calls second() → third()", "calls third() → fourth()", "tests chain.test.ts → fourth()", "tests second.test.ts → second()"]);
        expect(said(plan.undrawn)).toEqual(["tests chain.test.ts → first()"]);
    });
});

describe("planBoard on a long chain of calls", () => {
    it("starts a card at its band's top rather than hang it more than maxDrop below, so the band doesn't become a staircase", async () => {
        const chain = syntheticPr("feat: a chain", [
            { path: "src/chain.ts", functions: Array.from({ length: 7 }, (_, i) => ({ name: `link${i}`, body: 30, calls: i < 6 ? [`link${i + 1}`] : [], change: "changed" as const })) },
        ]);
        const review = await reviewOf(chain);
        const plan = planBoard(review);
        const tops = review.pins.filter((p) => p.kind === "change").map((p) => getOrThrow(plan.pins, p.id).y);
        expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(LAYOUT.maxDrop);
        expect(tops.filter((y) => y === Math.min(...tops)).length).toBeGreaterThan(1);
        expect(plan.undrawn).toEqual([]);
    });
});

describe("planBoard without functions", () => {
    it("draws a files-mode board's strings, and a docs-only board as the PR card beside one row", async () => {
        const files = syntheticPr("chore: docs", [
            { path: "README.md", text: ["One."] },
            { path: "docs/guide.md", text: ["Two."] },
        ]);
        const docs = await reviewOf(files);
        const plan = planBoard(docs);
        expect(docs.mode).toBe("files");
        const pr = getOrThrow(plan.pins, "pr");
        const row = [...plan.pins].filter(([id]) => id !== "pr").map(([, r]) => r);
        expect(row.every((r) => r.y === pr.y && r.x >= pr.x + pr.width + LAYOUT.columnGap)).toBe(true);
        const linked = await reviewOf({
            pr: { ...files.pr, changedFiles: 2 },
            files: [
                { path: "src/app.js", status: "modified", additions: 1, deletions: 0, patch: '@@ -1,1 +1,2 @@\n import { size } from "./size.js"\n+console.log(size)' },
                { path: "src/size.js", status: "modified", additions: 1, deletions: 1, patch: "@@ -1,1 +1,1 @@\n-export const size = 1\n+export const size = 2" },
            ],
            raw: new Map([
                ["src/app.js", 'import { size } from "./size.js"\nconsole.log(size)'],
                ["src/size.js", "export const size = 2"],
            ]),
        });
        const strings = planBoard(linked).strings;
        expect([linked.mode, strings.map((s) => s.kind), strings.every((s) => s.style.color === STRING_COLOURS[0])]).toEqual(["files", ["uses"], true]);
    });
});
