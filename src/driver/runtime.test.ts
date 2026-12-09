import { afterAll, afterEach, beforeAll, describe, expect, it, jest } from "@jest/globals";
import type { DrawdyElementSchema, DriverSubscriptionEvent } from "@drawdy/driver-protocol";
import type { CodeCard, LoadingView, LoadStage, PanelView, PrCardView, PrList, RepoList } from "../shared/protocol.ts";
import { fakeFetch, serveFetch } from "../test/fake-fetch.ts";
import { fakeGithubApi, type FakePr, type FakeRepo } from "../test/fake-github.ts";
import { readSaved } from "../test/fixture.ts";
import { fakeHost, keptStorage, srcDocOf, type HostElement } from "../test/fake-host.ts";
import { nodeWorkers } from "../test/node-worker.ts";
import { present } from "../test/result.ts";
import { gate, idsFrom } from "../test/suite.ts";
import { deferred } from "../lib/core/promises.ts";
import { isPlainObject, noop, uniq } from "../vendor/es-toolkit.ts";
import type { GithubFailure } from "../lib/github/github.ts";
import { STRING_COLOURS } from "../lib/board/palette.ts";
import { Lexer } from "../vendor/marked.ts";
import type { Handlers } from "./host/ddp.ts";
import { inWords, type Refused } from "./report/failure.ts";
import { isCardMark, markOf } from "./board/elements.ts";
import { createRuntime } from "./runtime.ts";
import { annotationOf, lineOf, listAnnotationOf, rebuildFailureOf } from "./report/words.ts";
import { clockOf } from "./report/when.ts";

/** A screen's view holds only its own fields: these tests read one through the phase they expect. */
type Phase = PanelView["phase"];
type ViewIn<P extends Phase> = Extract<PanelView, { phase: P }>;

const isIn = <P extends Phase>(view: PanelView, phase: P): view is ViewIn<P> => view.phase === phase;

const viewIn = <P extends Phase>(view: () => PanelView, phase: P): ViewIn<P> => {
    const shown = view();
    if (!isIn(shown, phase)) throw new Error(`the panel shows the ${shown.phase} view, not the ${phase} view`);
    return shown;
};

const shows = <P extends Phase>(view: () => PanelView, phase: P, test: (shown: ViewIn<P>) => boolean = () => true): boolean => {
    const shown = view();
    return isIn(shown, phase) && test(shown);
};

const prCard = (view: () => PanelView): PrCardView => {
    const { card } = viewIn(view, "reading");
    if (card?.kind !== "pr") throw new Error(`the reading view is at ${card ? card.pin : "no card"}, not the PR card`);
    return card;
};

const codeCard = (view: () => PanelView): CodeCard => {
    const { card } = viewIn(view, "reading");
    if (card?.kind !== "code") throw new Error(`the reading view is at ${card ? "the PR card" : "no card"}, not a code card`);
    return card;
};

const readyRepos = (view: () => PanelView): Extract<RepoList, { status: "ready" }> => {
    const { repos } = viewIn(view, "start");
    if (repos?.status !== "ready") throw new Error(`the repositories are ${repos ? repos.status : "not listed"}`);
    return repos;
};

/** How the panel says a failure, in words' own output: these tests assert which failure shows, `words.test.ts` its sentence. */
const told = (why: Parameters<typeof annotationOf>[0]) => annotationOf(why, { now: Date.now() });
const NOT_FOUND = told({ kind: "not-found", token: "none" });
const OFFLINE = lineOf(told({ kind: "network" }), "list");
const refusedOf = (command: Refused["command"]): Refused => ({ kind: "refused", command, type: "unauthorized", message: "Permission denied" });

const fakeGithub = fakeFetch("hono-5513.json").fetch;
const HONO = "https://github.com/honojs/hono/pull/5513";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until `ready` holds, for at most `ms`; when it never does, fails with what it waited for, by its source. */
const until = async (ready: () => boolean, ms = 2000) => {
    for (let i = 0; i < ms / 10; i++) {
        if (ready()) return;
        await wait(10);
    }
    if (!ready()) throw new Error(`waited ${ms} ms for ${ready.toString()}`);
};

const boot = async (options: { panel?: boolean; extra?: Handlers } = {}) => {
    /** The runtime's own handler, once it is made: the host's answers may send it events before. */
    const driver: { handle: (event: DriverSubscriptionEvent) => Promise<void> } = { handle: async () => undefined };
    const handle = (event: DriverSubscriptionEvent) => driver.handle(event);
    const message = (body: unknown) => handle({ type: "subscription:webview:message", subscriptionId: "t", body: { webviewDomId: "pr-blackboard:panel", message: body } });
    const host = fakeHost({ width: 1920, height: 1080 }, {
        "command:webview:create": () => {
            setTimeout(() => void message({ type: "ready" }));
            return { created: true };
        },
        "command:webview:post-message": () => ({ posted: true }),
        "command:kv-storage:get": () => ({}),
        "command:kv-storage:set": () => undefined,
        "command:dom:create-action-button": () => ({ created: true }),
        ...options.extra,
    });
    const runtime = createRuntime({
        issueCommand: host.issueCommand,
        manifest: { driverId: "a.pr-blackboard", driverName: "PR Blackboard", driverVersion: "0", main: "index.js", permissions: [] },
        styling: host.styling,
        generateId: idsFrom("id"),
    });
    driver.handle = runtime.handle;
    await runtime.start();
    const openPanel = async () => {
        await handle({ type: "subscription:dom:element-clicked", subscriptionId: "t", body: { domElementId: "pr-blackboard:open", clientX: 0, clientY: 0 } });
        await wait(20);
    };
    if (options.panel !== false) await openPanel();
    const views = host.views;
    const view = (): PanelView => {
        const last = views().at(-1);
        if (!last) throw new Error("the panel has been sent no view");
        return last;
    };
    const flew = () => host.calls.some((c) => c.type === "command:camera:fly-to-rect");
    /** Opens hono#5513 from the panel, and waits for its board to land: the camera's one flight. */
    const openHono = async (ms?: number) => {
        await message({ type: "open", url: HONO });
        await until(flew, ms);
    };
    const click = (ids: string[], at: { x: number; y: number }) =>
        handle({ type: "subscription:scene:click", subscriptionId: "t", body: { drawdyElementIds: ids, cursor: { canvasSpace: at, domSpace: at } } });
    return { host, handle, message, view, views, click, openPanel, openHono };
};

type Booted = Awaited<ReturnType<typeof boot>>;
type Host = ReturnType<typeof fakeHost>;

/** A reload: a new runtime over the board `first` pinned, its panel not opened. */
const reload = async (first: Booted) => {
    const next = await boot({ panel: false });
    next.host.adopt(...first.host.elements);
    return next;
};

const cardsOf = (host: Host) => new Map(host.marks().flatMap(({ id, mark, rect }) => (isCardMark(mark) ? [[mark.pin, { id, rect, mark }] as const] : [])));

const loadingViews = (host: Host) => host.views().flatMap((v) => (v.phase === "loading" ? [v] : []));

const lastPage = (host: Host) => srcDocOf(present(host.requestsOf("command:dom:upsert-floating-element").at(-1), "a page opened").schema);

const ours = (host: Host) => host.marks().map((e) => e.id);

// GitHub and jsDelivr serve the saved hono#5513, unless a test serves its own; the parser worker's script runs on a thread of its own.
const realFetch = globalThis.fetch;
const realSetTimeout = globalThis.setTimeout;
const workers = nodeWorkers();
beforeAll(() => {
    serveFetch(fakeGithub);
    Object.assign(globalThis, { Worker: workers.Worker });
    // The parser ends a worker idle for 30 s: a timer that long doesn't hold the test run open after the last test.
    Object.assign(globalThis, {
        setTimeout: (handler: () => void, ms?: number) => {
            const timer = realSetTimeout(handler, ms);
            return (ms ?? 0) >= 30_000 ? timer.unref() : timer;
        },
    });
});
afterEach(() => {
    workers.stop();
    serveFetch(fakeGithub);
    jest.restoreAllMocks();
});
afterAll(() => {
    globalThis.fetch = realFetch;
    globalThis.setTimeout = realSetTimeout;
    Reflect.deleteProperty(globalThis, "Worker");
});

describe("the runtime on hono#5513", () => {

    it("registers its button, pins the board in one call, moves the camera only after it, once, and makes the PR card current", async () => {
        // jsDelivr takes a moment, as over a network, so the download shows beside the reads.
        serveFetch(async (url: string) => {
            if (url.startsWith("https://cdn.jsdelivr.net/")) await wait(60);
            return fakeGithub(url);
        });
        const { host, view, openHono } = await boot();
        expect(host.calls.some((c) => c.type === "command:dom:create-action-button")).toBe(true);
        expect(host.calls.some((c) => c.type.includes("context-menu"))).toBe(false);
        const from = host.calls.length;
        await openHono();
        const types = host.calls.slice(from).map((c) => c.type);
        const add = types.indexOf("command:scene:add-drawdy-elements");
        expect(types.filter((t) => t === "command:scene:add-drawdy-elements")).toHaveLength(1);
        expect(types.slice(0, add)).not.toContain("command:camera:fly-to-rect");
        expect(types.slice(add).filter((t) => t === "command:camera:fly-to-rect")).toHaveLength(1);
        // The board lands at step 1, the overview, with the description in the panel: 1 / 10, Previous off, Next on.
        expect(view()).toMatchObject({ phase: "reading", current: 0, total: 10, hasPrevious: false, hasNext: true, pr: { author: "usualoma", files: 4 }, warnings: [], card: { kind: "pr" } });
        expect(viewIn(view, "reading").card).toHaveProperty("description", expect.stringContaining("<h3>Behavior change</h3>"));
        // Cards carry both themes, so each reader sees their own: nothing on the board records the pinner's.
        const pinned = present(host.requestsOf("command:scene:add-drawdy-elements")[0], "the pinning call").elements;
        const cards = pinned.flatMap((e) => (e.type === "component" ? [srcDocOf(e.schema)] : []));
        expect(cards.every((html) => html.includes("color-scheme: light dark;") && html.includes("@media (prefers-color-scheme: dark)"))).toBe(true);
        expect(present(pinned.find((e) => markOf(e.meta)?.part === "pr"), "the PR card").meta).not.toHaveProperty("prBlackboard.theme");
        const views: LoadStage[][] = loadingViews(host).map((v) => v.loading);
        // As a CI job: every step ended, each with the time it took, and no `first time only`; pinning showed under way before.
        expect(present(views.at(-1)).map((l) => `${l.state} ${l.label}${l.note ? ` · ${l.note}` : ""}`)).toEqual(["done Reading the PR", "done Downloading the parser", "done Reading 4 changed files", "done Finding the lines", "done Pinning 10 cards"]);
        expect(present(views.at(-1)).every((l) => /^\d+\.\d s$/.test(l.meta ?? ""))).toBe(true);
        expect(views.some((steps) => present(steps.at(-1)).state === "active" && present(steps.at(-1)).label === "Pinning 10 cards")).toBe(true);
        // The download runs beside the reads, a row for TypeScript, while the changed files are listed under theirs.
        const beside = present(views.find((steps) => steps[1].key === "parser" && steps[1].state === "active" && steps[2].state === "active"));
        expect(beside[1].rows).toEqual([{ label: "TypeScript", state: "active" }]);
        expect(present(beside[2].rows).map((r) => r.label)).toEqual(["src/compose.ts", "src/hono-base.ts", "src/compose.test.ts", "src/hono.test.ts"]);
    });

    it.each([
        ["the PR card current, as after pinning", null, { current: 1, card: { kind: "pr" } }],
        ["the card last clicked current", "src/compose.ts:18", { current: 4, card: { name: "compose()" } }],
    ])("picks up a board already pinned after a reload, with %s, and leaves the camera", async (_what, clicked, expected) => {
        const first = await boot();
        await first.openHono();
        const { host, click, openPanel, view } = await reload(first);
        const card = clicked && present(cardsOf(host).get(clicked));
        if (card) await click([card.id], { x: card.rect.x + 40, y: card.rect.y + 66 });
        const from = host.calls.length;
        await openPanel();
        await until(() => view().phase === "reading");
        expect(view()).toMatchObject({ phase: "reading", hasNext: true, ...expected });
        expect(host.calls.slice(from).map((c) => c.type)).not.toContain("command:camera:fly-to-rect");
    });
});

describe("the reading view on hono#5513", () => {

    const opened = async (extra: Handlers = {}) => {
        const booted = await boot({ extra });
        await booted.openHono();
        return booted;
    };

    it("names each link in its string's colour, from the string's mark, and a link with no string in none", async () => {
        const { host, message, view } = await opened();
        const colours = new Map(
            host.requestsOf("command:scene:add-drawdy-elements").flatMap((r) =>
                r.elements.flatMap((e) => {
                    const mark = markOf(e.meta);
                    return e.type === "arrow" && mark?.part === "link" ? [[mark.link, e.color] as const] : [];
                })
            )
        );
        for (let i = 0; i < 4; i++) {
            const at = viewIn(view, "reading").current;
            await message({ type: "next" });
            await until(() => shows(view, "reading", (v) => v.current !== at));
        }
        const card = codeCard(view);
        expect(card.name).toBe("compose()");
        const chips = card.links.flatMap((row) => row.chips);
        expect(chips.map((c) => [c.name, c.colour === null ? null : STRING_COLOURS[c.colour]])).toEqual(chips.map((c) => [c.name, colours.get(c.link) ?? null]));
        // hono-base.ts imports compose(), but its string finds no route: the panel names it uncoloured.
        expect(chips.find((c) => c.name === "hono-base.ts")).toMatchObject({ colour: null });
        expect(chips.filter((c) => c.colour !== null).length).toBeGreaterThan(1);
    });

    it("makes the PR card current on Description, step 2, and flies the camera to it; the steps go on from there, and back to the overview", async () => {
        const { host, message, view } = await opened();
        for (const step of [1, 2, 3]) {
            await message({ type: "next" });
            await until(() => shows(view, "reading", (v) => v.current === step));
        }
        expect(view()).toMatchObject({ current: 3, hasPrevious: true });
        const flights = () => host.calls.filter((c) => c.type === "command:camera:fly-to-rect").length;
        const flown = flights();
        await message({ type: "description" });
        await until(() => shows(view, "reading", (v) => v.card?.kind === "pr") && flights() > flown);
        expect(view()).toMatchObject({ current: 1, hasPrevious: true, hasNext: true, card: { kind: "pr" } });
        expect(flights()).toBe(flown + 1);
        await message({ type: "next" });
        await until(() => shows(view, "reading", (v) => v.current === 2));
        expect(view()).toMatchObject({ current: 2, card: { name: "#dispatch()" } });
        // Back past the description, the overview flies to the whole board.
        for (const step of [1, 0]) {
            const at = flights();
            await message({ type: "previous" });
            await until(() => shows(view, "reading", (v) => v.current === step) && flights() > at);
        }
        expect(view()).toMatchObject({ current: 0, hasPrevious: false, hasNext: true, card: { kind: "pr" } });
    });

    it("shows a failed action's error on the toolbar's line, in the reading view, until the next action", async () => {
        const pane = { refused: false };
        const { message, view } = await opened({
            "command:dom:upsert-floating-element": () => {
                if (pane.refused) throw new Error("no room");
                return { created: true };
            },
        });
        pane.refused = true;
        for (const step of [1, 2]) {
            await message({ type: "next" });
            await until(() => shows(view, "reading", (v) => v.current === step));
        }
        await message({ type: "view-file" });
        await until(() => view().error !== null);
        const refused: Refused = { kind: "refused", command: "command:dom:upsert-floating-element", type: "runtime", message: "no room" };
        expect(view()).toMatchObject({ phase: "reading", card: { name: "#dispatch()" }, error: lineOf(told(refused), "action") });
        await message({ type: "next" });
        expect(view().error).toBeNull();
    });
});

describe("the runtime and GitHub", () => {

    it("says which links work when one isn't a GitHub pull request, in the start view, the only place errors show", async () => {
        const { message, view, openHono } = await boot();
        await message({ type: "open", url: "https://gitlab.com/a/b/-/merge_requests/1" });
        expect(view()).toMatchObject({ phase: "start", error: { text: "Only GitHub PR links work, like github.com/owner/repo/pull/123.", on: "field" } });
        await openHono();
        await message({ type: "open", url: "not a link" });
        expect(view()).toMatchObject({ phase: "start", error: { text: expect.stringMatching(/^Only GitHub/), on: "field" } });
    });

    it("closes View file on Esc; goes back to the start view on Back, the pane closed and the board kept; a click on one of its cards reads it again", async () => {
        const { host, message, view, click, openHono } = await boot();
        await openHono();
        for (const step of [1, 2]) {
            await message({ type: "next" });
            await until(() => shows(view, "reading", (v) => v.current === step));
        }
        const upserts = () => host.calls.filter((c) => c.type === "command:dom:upsert-floating-element").length;
        await message({ type: "view-file" });
        // From the overview, View file first brings the camera to where it reads.
        await until(() => upserts() > 0);
        const esc = host.calls.length;
        await message({ type: "close" });
        await wait(20);
        expect(host.calls.slice(esc).map((c) => c.type)).toContain("command:dom:remove-floating-element");
        const shown = upserts();
        await message({ type: "view-file" });
        await until(() => upserts() > shown);
        expect(viewIn(view, "reading").parent).toEqual({ to: "start" });
        const from = host.calls.length;
        await message({ type: "back" });
        await wait(20);
        const start = viewIn(view, "start");
        expect([start.error, ["shortRef", "card", "pr"].filter((field) => field in start)]).toEqual([null, []]);
        expect(host.calls.slice(from).map((c) => c.type)).toContain("command:dom:remove-floating-element");
        expect(host.calls.slice(from).filter((c) => /^command:scene:(remove|delete)/.test(c.type))).toEqual([]);
        const card = present(cardsOf(host).get("src/compose.ts:18"));
        await click([card.id], { x: card.rect.x + 40, y: card.rect.y + 20 });
        await wait(20);
        expect(view()).toMatchObject({ phase: "reading", error: null, card: { name: "compose()" } });
        expect(viewIn(view, "reading").shortRef).toBe("honojs/hono#5513");
    });

    it("flies to a pull request already on the board at its head commit, silently, and pins nothing more", async () => {
        const { host, message, view, openHono } = await boot();
        await openHono();
        const adds = () => host.calls.filter((c) => c.type === "command:scene:add-drawdy-elements").length;
        const flights = () => host.calls.filter((c) => c.type === "command:camera:fly-to-rect").length;
        const before = flights();
        await message({ type: "open", url: HONO });
        await until(() => flights() > before);
        expect([adds(), view().phase, view().error]).toEqual([1, "reading", null]);
    });

    it("works from the board after a reload with the panel never opened: a fold row opens View file, a label follows its string", async () => {
        const first = await boot();
        await first.openHono();
        const { host, click } = await reload(first);
        const subscribed = host.calls.map((c) => c.type);
        expect(subscribed).toEqual(expect.arrayContaining(["subscription:scene:click", "subscription:scene:elements-removed", "subscription:scene:elements-replaced", "subscription:keyboard:control-keys"]));
        expect(subscribed).not.toContain("subscription:camera:moved-rapid");
        const compose = present(cardsOf(host).get("src/compose.ts:18"));
        const fold = present(present(compose.mark.folds, "compose()'s folds")[0], "compose()'s first fold");
        const from = host.calls.length;
        await click([compose.id], { x: compose.rect.x + 100, y: compose.rect.y + fold[0] + 10 });
        await until(() => host.calls.slice(from).some((c) => c.type === "command:dom:upsert-floating-element"));
        const types = host.calls.slice(from).map((c) => c.type);
        expect(types[0]).toBe("command:scene:get-drawdy-elements");
        expect(types).toContain("command:dom:upsert-floating-element");
        expect(types).toContain("subscription:camera:moved-rapid");
        const label = present(host.marks().find((e) => e.mark.part === "label"), "a label").id;
        // Far from the cards, so following the string has somewhere to fly.
        Object.assign(host.camera, { x: 50_000, y: 50_000 });
        const before = host.calls.length;
        await click([label], { x: 0, y: 0 });
        await wait(20);
        expect(host.calls.slice(before).map((c) => c.type)).toContain("command:camera:fly-to-rect");
    });

    it("opens a card's whole file from its View file row, read from raw.githubusercontent.com once a session", async () => {
        const asked: string[] = [];
        serveFetch(async (url: string) => {
            asked.push(url);
            return fakeGithub(url);
        });
        const { host, click, openHono } = await boot();
        await openHono();
        const compose = present(cardsOf(host).get("src/compose.ts:18"));
        const at = { x: compose.rect.x + 200, y: compose.rect.y + present(compose.mark.full, "compose()'s View file row") + 10 };
        const reads = () => asked.filter((url) => url.startsWith("https://raw.githubusercontent.com/honojs/hono/") && url.endsWith("/src/compose.ts")).length;
        const read = reads();
        const from = host.calls.length;
        await click([compose.id], at);
        await until(() => host.calls.slice(from).some((c) => c.type === "command:dom:upsert-floating-element"));
        const page = lastPage(host);
        expect(page).toContain('<span class="base">compose.ts</span>');
        expect(page).toContain('<div class="lines"');
        expect(page).toContain("<i>77</i>");
        expect(reads() - read).toBe(1);
        // Opened again in the same session, it costs no request, and no request ever goes to the API for it.
        const api = asked.filter((url) => url.startsWith("https://api.github.com/")).length;
        await click([compose.id], at);
        await wait(50);
        expect([reads() - read, asked.filter((url) => url.startsWith("https://api.github.com/")).length]).toEqual([1, api]);
    });

    it("says why on the loading view, at its failed step, when the panel opens on a board it can't pick up", async () => {
        const first = await boot();
        await first.openHono();
        // A teammate with no copy of the review, on a network GitHub is limiting.
        serveFetch(async () => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } }));
        const { openPanel, view } = await reload(first);
        await openPanel();
        await until(() => shows(view, "loading", (v) => v.failure !== null));
        expect(view()).toMatchObject({
            phase: "loading",
            shortRef: "honojs/hono#5513",
            failure: told({ kind: "rate-limited", resetAt: null, token: "none" }),
        });
        expect(viewIn(view, "loading").loading.map((l) => `${l.key} ${l.state}`)).toEqual(["pr failed", "files todo", "link todo", "pin todo"]);
    });

    it("keeps a failed open on the loading view at the step it failed on, why under the steps, until Back; Try again opens it, reusing the PR read", async () => {
        const net = fakeFetch("hono-5513.json");
        serveFetch(async (url: string) => (url.startsWith("https://cdn.jsdelivr.net/") ? new Response("", { status: 503 }) : net.fetch(url)));
        const { host, message, view } = await boot();
        await message({ type: "open", url: HONO });
        await until(() => shows(view, "loading", (v) => v.failure !== null));
        const download = inWords("Couldn't download the TypeScript parser from cdn.jsdelivr.net. Try again.");
        expect(view()).toMatchObject({ phase: "loading", error: null, failure: annotationOf(download, { now: Date.now(), step: "parser" }) });
        expect(viewIn(view, "loading").loading.map((l) => `${l.key} ${l.state}`)).toEqual(["pr done", "parser failed", "files todo", "link todo", "pin todo"]);
        expect(viewIn(view, "loading").loading[1].rows).toEqual([{ label: "TypeScript", state: "failed" }]);
        await message({ type: "back" });
        const start = viewIn(view, "start");
        expect([start.error, ["loading", "warnings", "failure", "shortRef"].filter((field) => field in start)]).toEqual([null, []]);
        // Try again sends the tag's `owner/repo#number`, and the PR and its files read before cost nothing more.
        serveFetch(net.fetch);
        const asked = net.requests.length;
        await message({ type: "open", url: "honojs/hono#5513" });
        await until(() => host.calls.some((c) => c.type === "command:camera:fly-to-rect"), 20_000);
        expect(view()).toMatchObject({ phase: "reading", card: { kind: "pr" } });
        expect(net.requests.slice(asked).filter((url) => url.startsWith("https://api.github.com/"))).toEqual([]);
    }, 30_000);

    it("warns on the loading view and at the PR card when this network's GitHub requests run low, and the start view says when they reset", async () => {
        const net = fakeFetch("hono-5513.json");
        const reset = Math.ceil(Date.now() / 1000) + 38 * 60;
        serveFetch(async (url: string) => {
            const res = await net.fetch(url);
            if (!url.startsWith("https://api.github.com/")) return res;
            return new Response(await res.text(), { headers: { "x-ratelimit-limit": "60", "x-ratelimit-remaining": url.includes("/files") ? "3" : "4", "x-ratelimit-reset": String(reset) } });
        });
        const { host, view, message, openHono } = await boot();
        await openHono();
        const loading: LoadingView[] = loadingViews(host);
        const warned = present(loading.find((v) => v.warnings.length > 0));
        expect(warned.warnings.map((a) => a.title)).toEqual(["3 GitHub requests left"]);
        expect(warned.loading[0]).toMatchObject({ key: "pr", state: "warning" });
        expect([prCard(view).kind, viewIn(view, "reading").warnings.map((w) => w.title)]).toEqual(["pr", ["3 GitHub requests left"]]);
        // The reading view keeps them at every step: the view before the first step shows them.
        await message({ type: "next" });
        await until(() => shows(view, "reading", (v) => v.current === 1));
        expect(view()).toMatchObject({ phase: "reading", warnings: [{ title: "3 GitHub requests left" }] });
        expect(view()).not.toHaveProperty("requests");
        await message({ type: "back" });
        expect(viewIn(view, "start").requests).toEqual({ left: 3, limit: 60, low: true, ofToken: false, resets: clockOf(reset * 1000) });
    });
});

describe("a private PR, the reader's GitHub token and its repositories", () => {
    const TOKEN = "github_pat_11AAAAAAA0123456789abcdef";
    const saved = readSaved("hono-5513.json");
    const raw = `https://raw.githubusercontent.com/${saved.pull.head.repo.full_name}/${saved.pull.head.sha}/`;

    const T0 = Date.now();
    const hoursAgo = (hours: number) => new Date(T0 - hours * 3_600_000).toISOString();
    const openPr = (number: number, author: string, opened: number, draft = false): FakePr => ({ number, title: `Change ${number}`, author, state: "OPEN", draft, createdAt: hoursAgo(opened), updatedAt: hoursAgo(opened), closedAt: null });
    /** Merged, or closed unmerged when its number is a multiple of 4; `updated` after closing when someone commented since. */
    const closedPr = (number: number, closed: number, updated = closed): FakePr => ({
        number,
        title: `Change ${number}`,
        author: ["mira", "ana", "jonas"][number % 3],
        state: number % 4 === 0 ? "CLOSED" : "MERGED",
        createdAt: hoursAgo(closed + 48),
        updatedAt: hoursAgo(updated),
        closedAt: hoursAgo(closed),
    });

    /**
     * acme/billing: three open PRs, the newest opened second; 130 closed in an order their numbers don't follow, every
     * fifth updated after it closed; and #100, closed a year ago and updated an hour ago, which comes last.
     */
    const billing: FakeRepo = {
        owner: "acme",
        name: "billing",
        private: true,
        prs: [
            openPr(482, "mira", 48),
            openPr(481, "jonas", 3),
            openPr(479, "mira", 96, true),
            ...Array.from({ length: 130 }, (_, i) => {
                const n = 300 + i;
                const closed = 2 + ((n * 37) % 130) * 5;
                return closedPr(n, closed, n % 5 === 0 ? closed - 1.5 : closed);
            }),
            closedPr(100, 9000, 1),
        ],
    };
    /** acme/web: 55 open PRs, more than a page. */
    const web: FakeRepo = { owner: "acme", name: "web", private: false, prs: Array.from({ length: 55 }, (_, i) => openPr(600 - i, "ana", i + 1)) };
    /** acme/legacy: 200 PRs closed long ago, all relabelled within the last day: none shows until GitHub has sent them all. */
    const legacy: FakeRepo = { owner: "acme", name: "legacy", private: true, prs: Array.from({ length: 200 }, (_, i) => closedPr(i + 1, 8000 + i, (i % 24) + 0.1)) };
    const REPOS = [billing, web, { owner: "acme", name: "status-page", private: false, prs: [] }, legacy];

    /**
     * hono#5513 as if its repository were private: GitHub's API answers only with the token, and the raw host never.
     * `files: "refused"` is a token without Contents: the PR reads, its files don't. The token's repositories and their
     * PRs come from GitHub (`api`), as acme's, for login mira.
     */
    const privateGithub = (options: { files?: "refused" } = {}) => {
        const net = fakeFetch("hono-5513.json");
        const api = fakeGithubApi({ token: TOKEN, login: "mira", repos: [...REPOS] });
        const asked: { url: string; auth?: string }[] = [];
        const fetch = async (url: string, init?: { headers?: Record<string, string>; body?: string }) => {
            const auth = init?.headers?.Authorization;
            asked.push({ url, auth });
            const answered = await api.answer(url, init);
            if (answered) return answered;
            if (url.startsWith("https://raw.githubusercontent.com/")) return new Response("", { status: 404 });
            if (!url.startsWith("https://api.github.com/")) return net.fetch(url);
            if (auth !== `Bearer ${TOKEN}`) return new Response("{}", { status: 404 });
            const contents = /^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/contents\/(.+)\?ref=[0-9a-f]+$/.exec(url);
            if (contents && options.files === "refused") return new Response(JSON.stringify({ message: "Resource not accessible by personal access token" }), { status: 403 });
            if (contents) return net.fetch(raw + contents[1]);
            const res = await net.fetch(url);
            if (!/\/pulls\/\d+$/.test(url)) return res;
            const pull = await res.json();
            return new Response(JSON.stringify({ ...pull, base: { ...pull.base, repo: { ...pull.base.repo, private: true } } }), { headers: res.headers });
        };
        return { fetch, asked, api };
    };

    const storage = () => {
        const kept = new Map<string, unknown>();
        const secrets = new Map<string, string>();
        const extra = {
            ...keptStorage(kept),
            "command:kv-storage:delete": (req) => ({ deleted: kept.delete(req.key) }),
            "command:secure-key-store:get": (req) => (secrets.has(req.key) ? { got: secrets.get(req.key) } : {}),
            "command:secure-key-store:set": (req) => void secrets.set(req.key, req.value),
            "command:secure-key-store:delete": (req) => ({ deleted: secrets.delete(req.key) }),
        } satisfies Handlers;
        return { kept, secrets, extra };
    };

    /** A runtime over `github` with mira's token saved on this device, the start view's repositories read. */
    const signedIn = async (github: ReturnType<typeof privateGithub>, host: Handlers = {}) => {
        serveFetch(github.fetch);
        const { secrets, kept, extra } = storage();
        secrets.set("github-token", TOKEN);
        kept.set("github-token-owner", { login: "mira" });
        const booted = await boot({ extra: { ...extra, ...host } });
        await until(() => shows(booted.view, "start", (v) => v.repos !== null && v.repos.status !== "loading"));
        return booted;
    };

    const prsOf = (view: () => PanelView) => (): Extract<PrList, { status: "ready" }> => {
        const { prs } = viewIn(view, "repo").repo;
        if (prs.status !== "ready") throw new Error(`the PRs are ${prs.status}`);
        return prs;
    };

    it("offers a token when a PR isn't found, then opens it once the token is saved, its files read with the token", async () => {
        const github = privateGithub();
        serveFetch(github.fetch);
        const { secrets, extra } = storage();
        const { host, message, view } = await boot({ extra });
        expect(host.calls.some((c) => c.type.startsWith("command:secure-key-store:"))).toBe(false);
        await message({ type: "open", url: HONO });
        await until(() => shows(view, "loading", (v) => v.failure !== null));
        expect(view()).toMatchObject({ phase: "loading", failure: NOT_FOUND, access: { state: "none" } });

        await message({ type: "token" });
        await until(() => view().access.busy === null);
        expect(view()).toMatchObject({ phase: "token", resume: "honojs/hono#5513", access: { state: "none" } });

        await message({ type: "save-token", token: TOKEN });
        await until(() => host.calls.some((c) => c.type === "command:camera:fly-to-rect"), 6000);
        expect(secrets.get("github-token")).toBe(TOKEN);
        expect(view()).toMatchObject({ phase: "reading", private: true, access: { state: "saved", login: "mira" }, pr: { author: "usualoma", files: 4 }, card: { kind: "pr" } });
        // The loading view knew the repository is private once the PR was read, before any card was pinned.
        const loading = loadingViews(host);
        expect(loading.some((v) => v.private && v.loading.find((step) => step.key === "pin")?.state === "todo")).toBe(true);
        const files = github.asked.filter((a) => a.url.includes("/contents/"));
        expect(files.length).toBeGreaterThan(0);
        expect(files.every((a) => a.auth === `Bearer ${TOKEN}`)).toBe(true);
        // The token reaches GitHub's API only: never the raw host, jsDelivr or the panel.
        expect(github.asked.filter((a) => a.auth && !a.url.startsWith("https://api.github.com/"))).toEqual([]);
        expect(JSON.stringify(host.calls.filter((c) => c.type === "command:webview:post-message"))).not.toContain(TOKEN);
    });

    it("keeps an open's view when a token GitHub was still checking is saved after the reader left the token view, and its failure shows there", async () => {
        const github = privateGithub();
        const checked = deferred<void>();
        const answered = deferred<void>();
        const pr = { held: false };
        serveFetch(async (url, init) => {
            if (url === "https://api.github.com/user") await checked.promise;
            if (pr.held && /\/pulls\/\d+$/.test(url) && !init?.headers?.Authorization) await answered.promise;
            return github.fetch(url, init);
        });
        const { extra } = storage();
        const { message, view } = await boot({ extra });
        await message({ type: "open", url: HONO });
        await until(() => shows(view, "loading", (v) => v.failure !== null));
        await message({ type: "token" });
        await until(() => view().access.busy === null);
        await message({ type: "save-token", token: TOKEN });
        await until(() => view().access.busy === "checking");
        await message({ type: "back" });
        pr.held = true;
        await message({ type: "open", url: HONO });
        await until(() => shows(view, "loading", (v) => v.failure === null));
        checked.resolve();
        await until(() => view().access.state === "saved", 6000);
        expect(view().phase).toBe("loading");
        answered.resolve();
        await until(() => shows(view, "loading", (v) => v.failure !== null), 6000);
    }, 60_000);

    it("opens the waiting PR at once when the token view finds a token saved on another device", async () => {
        const github = privateGithub();
        serveFetch(github.fetch);
        const { secrets, kept, extra } = storage();
        secrets.set("github-token", TOKEN);
        const { message, view, host } = await boot({ extra });
        await message({ type: "open", url: HONO });
        await until(() => shows(view, "loading", (v) => v.failure !== null));
        // This device has no note of a token, so the open didn't read the store.
        expect(view()).toMatchObject({ failure: NOT_FOUND, access: { state: "none" } });
        await message({ type: "token" });
        await until(() => host.calls.some((c) => c.type === "command:camera:fly-to-rect"), 6000);
        expect(view()).toMatchObject({ phase: "reading", private: true, access: { state: "saved", login: "mira" } });
        expect(kept.get("github-token-owner")).toEqual({ login: "mira" });
    });

    it("fails at the files step, saying why, when the token reads the PR but not its files, and stops asking GitHub for them", async () => {
        const github = privateGithub({ files: "refused" });
        serveFetch(github.fetch);
        const { secrets, kept, extra } = storage();
        secrets.set("github-token", TOKEN);
        kept.set("github-token-owner", { login: "mira" });
        const { message, view } = await boot({ extra });
        await message({ type: "open", url: HONO });
        await until(() => shows(view, "loading", (v) => v.failure !== null), 6000);
        expect(view()).toMatchObject({ phase: "loading", failure: annotationOf({ kind: "no-access", sso: false }, { now: Date.now(), step: "files" }) });
        expect(viewIn(view, "loading").loading.find((step) => step.state === "failed")?.key).toBe("files");
        // The reads already under way may answer; none starts after the first refusal.
        expect(github.asked.filter((a) => a.url.includes("/contents/")).length).toBeLessThanOrEqual(4);
    });

    it("lists the token's repositories with their open PRs once it is saved; in one, its open PRs by opening and its closed ones by closing, exact across pages; Back and Clear from a PR opened there go back to it", async () => {
        const github = privateGithub();
        serveFetch(github.fetch);
        const { extra } = storage();
        const { host, message, view, views, click } = await boot({ extra });
        expect(view()).toMatchObject({ phase: "start", repos: null });
        await message({ type: "token" });
        await until(() => view().access.busy === null);
        await message({ type: "save-token", token: TOKEN });
        // Saved with no PR to open again: the start view, its repositories loading, then read.
        await until(() => shows(view, "start", (v) => v.repos?.status === "ready"));
        expect(views().some((v) => v.phase === "start" && v.repos?.status === "loading")).toBe(true);
        expect(view()).toMatchObject({ phase: "start", access: { state: "saved", login: "mira" }, requests: null });
        expect(viewIn(view, "start").repos).toEqual({
            status: "ready",
            notice: null,
            rows: [
                { owner: "acme", name: "billing", private: true, open: 3 },
                { owner: "acme", name: "web", private: false, open: 55 },
                { owner: "acme", name: "status-page", private: false, open: 0 },
                { owner: "acme", name: "legacy", private: true, open: 0 },
            ],
            total: 4,
            more: null,
        });

        await message({ type: "repo", owner: "acme", name: "billing" });
        const prs = prsOf(view);
        await until(() => shows(view, "repo", (v) => v.repo.prs.status === "ready"));
        expect(views().some((v) => v.phase === "repo" && v.repo.prs.status === "loading")).toBe(true);
        expect(viewIn(view, "repo").repo).toMatchObject({ owner: "acme", name: "billing", private: true });
        // Open: newest opened first, the draft in its place.
        expect(prs().open).toMatchObject({ total: 3, more: null });
        expect(prs().open.rows.map((r) => [r.number, r.state, r.author, r.when])).toEqual([
            [481, "open", "jonas", "opened 3 hours ago"],
            [482, "open", "mira", "opened 2 days ago"],
            [479, "draft", "mira", "opened 4 days ago"],
        ]);
        // Closed and merged: most recently closed first, each page's rows only where no unread PR can come before them.
        const closing = billing.prs.filter((p) => p.state !== "OPEN").sort((a, b) => present(b.closedAt).localeCompare(present(a.closedAt)) || b.number - a.number);
        const closed = () => prs().closed.rows.map((r) => r.number);
        expect(prs().closed).toMatchObject({ total: 131, more: "idle" });
        expect(closed().length).toBeGreaterThanOrEqual(20);
        expect(closed()).toEqual(closing.slice(0, closed().length).map((p) => p.number));
        expect(closed()).not.toContain(100);
        expect(prs().closed.rows[0]).toMatchObject({ number: closing[0].number, when: `${closing[0].state === "MERGED" ? "merged" : "closed"} 2 hours ago` });
        while (prs().closed.more === "idle") {
            const asked = github.api.asked.length;
            await message({ type: "more", list: "closed" });
            await until(() => github.api.asked.length > asked && prs().closed.more !== "loading");
            expect(closed()).toEqual(closing.slice(0, closed().length).map((p) => p.number));
        }
        expect(closed()).toEqual(closing.map((p) => p.number));
        expect(closed().at(-1)).toBe(100);

        // A PR opened here goes back here, its lists as they were: read within the minute, GitHub isn't asked again.
        const asked = github.api.asked.length;
        await message({ type: "open", url: "acme/billing#482" });
        await until(() => shows(view, "loading", (v) => v.pr !== null));
        expect(view()).toMatchObject({ parent: { to: "repo", owner: "acme", name: "billing" }, pr: { author: "usualoma", files: 4 }, private: true });
        await until(() => host.calls.some((c) => c.type === "command:camera:fly-to-rect"), 20_000);
        expect(view()).toMatchObject({ phase: "reading", parent: { to: "repo", owner: "acme", name: "billing" } });
        await message({ type: "back" });
        expect(view()).toMatchObject({ phase: "repo", repo: { owner: "acme", name: "billing", prs: { status: "ready" } } });
        expect(closed()).toEqual(closing.map((p) => p.number));
        // A click on its board from here reads it again, and Clear goes back here.
        const card = present(cardsOf(host).get("src/compose.ts:18"));
        await click([card.id], { x: card.rect.x + 40, y: card.rect.y + 20 });
        await until(() => view().phase === "reading");
        expect(viewIn(view, "reading").parent).toEqual({ to: "repo", owner: "acme", name: "billing" });
        await message({ type: "clear" });
        await until(() => view().phase === "repo");
        expect(host.marks()).toEqual([]);
        await message({ type: "back" });
        expect(view()).toMatchObject({ phase: "start", repos: { status: "ready", total: 4 } });
        expect(github.api.asked.length).toBe(asked);
    }, 30_000);

    it("cancels an open on Back while it loads: the repository it was opened from comes back, nothing is pinned, and the next open runs at once", async () => {
        const github = privateGithub();
        const files = deferred<void>();
        const fetch = github.fetch;
        github.fetch = async (url, init) => {
            if (/\/pulls\/\d+\/files/.test(url)) await files.promise;
            return fetch(url, init);
        };
        const { host, message, view, views } = await signedIn(github);
        await message({ type: "repo", owner: "acme", name: "billing" });
        await until(() => shows(view, "repo", (v) => v.repo.prs.status === "ready"));
        await message({ type: "open", url: "acme/billing#482" });
        await until(() => shows(view, "loading", (v) => v.pr !== null));
        expect(view()).toMatchObject({ phase: "loading", parent: { to: "repo", owner: "acme", name: "billing" } });
        await message({ type: "back" });
        expect(view()).toMatchObject({ phase: "repo", repo: { owner: "acme", name: "billing", prs: { status: "ready" } } });
        files.resolve();
        const adds = () => host.calls.filter((c) => c.type === "command:scene:add-drawdy-elements").length;
        const flights = () => host.calls.filter((c) => c.type === "command:camera:fly-to-rect").length;
        await message({ type: "open", url: "acme/billing#482" });
        await until(() => flights() > 0, 20_000);
        await wait(200);
        expect([adds(), flights(), view().phase]).toEqual([1, 1, "reading"]);
        const opens = views().filter((v) => v.phase === "loading" || v.phase === "reading");
        expect(opens.flatMap((v) => (v.phase === "loading" && v.failure ? [v.failure] : []))).toEqual([]);
    }, 30_000);

    it("takes off what the add placed when Back lands while it runs: no board the reader backed out of is left", async () => {
        const github = privateGithub();
        const added = deferred<void>();
        /** Where the add places its elements: the host, once it is made. */
        const board: { place: (...elements: DrawdyElementSchema[]) => void } = { place: noop };
        const { host, message, view, views } = await signedIn(github, {
            "command:scene:add-drawdy-elements": async (req) => {
                await added.promise;
                board.place(...req.elements);
            },
        });
        board.place = host.add;
        await message({ type: "repo", owner: "acme", name: "billing" });
        await until(() => shows(view, "repo", (v) => v.repo.prs.status === "ready"));
        await message({ type: "open", url: "acme/billing#482" });
        await until(() => host.calls.some((c) => c.type === "command:scene:add-drawdy-elements"), 20_000);
        await message({ type: "back" });
        expect(view()).toMatchObject({ phase: "repo", repo: { owner: "acme", name: "billing" } });
        added.resolve();
        await until(() => host.calls.some((c) => c.type === "command:scene:remove-drawdy-elements"));
        await wait(30);
        expect(host.marks()).toEqual([]);
        expect(host.calls.filter((c) => c.type === "command:camera:fly-to-rect")).toEqual([]);
        expect(view()).toMatchObject({ phase: "repo", error: null });
        expect(views().some((v) => v.phase === "reading")).toBe(false);
    }, 30_000);

    it("reads a group's next page on Show more, and fetches at most two more closed pages on its own while too few closed PRs show", async () => {
        const github = privateGithub();
        const { message, view } = await signedIn(github);
        const prs = prsOf(view);
        await message({ type: "repo", owner: "acme", name: "web" });
        await until(() => shows(view, "repo", (v) => v.repo.prs.status === "ready"));
        expect(prs().open).toMatchObject({ total: 55, more: "idle" });
        expect(prs().open.rows).toHaveLength(50);
        await message({ type: "more", list: "open" });
        await until(() => prs().open.more === null);
        expect(prs().open.rows.map((r) => r.number)).toEqual(web.prs.map((p) => p.number));
        expect(prs().closed).toEqual({ rows: [], total: 0, more: null });

        const from = github.api.asked.length;
        await message({ type: "back" });
        await message({ type: "repo", owner: "acme", name: "legacy" });
        await until(() => github.api.asked.length - from === 3 && prs().closed.more === "idle");
        await wait(30);
        // The first page of each group, then two closed pages more on its own: still none can show, so it waits.
        expect(github.api.asked.slice(from).map((v) => v.closed)).toEqual([null, "50", "100"]);
        expect(prs().closed).toEqual({ rows: [], total: 200, more: "idle" });
        await message({ type: "more", list: "closed" });
        await until(() => prs().closed.more === null);
        expect(prs().closed.rows).toHaveLength(200);
        expect(github.api.asked.length - from).toBe(4);
    });

    it("keeps a group's rows when Show more fails, says why above them, and Try again, or Show more, asks for that page again: the line goes once it works", async () => {
        const github = privateGithub();
        const net = { offline: false };
        const fetch = github.fetch;
        github.fetch = async (url, init) => {
            if (net.offline && url === "https://api.github.com/graphql") throw new TypeError("Failed to fetch");
            return fetch(url, init);
        };
        const { message, view } = await signedIn(github);
        const prs = prsOf(view);
        await message({ type: "repo", owner: "acme", name: "web" });
        await until(() => shows(view, "repo", (v) => v.repo.prs.status === "ready"));
        net.offline = true;
        await message({ type: "more", list: "open" });
        await until(() => view().error !== null);
        expect(view()).toMatchObject({ phase: "repo", error: OFFLINE });
        expect(prs().open).toMatchObject({ total: 55, more: "idle" });
        expect(prs().open.rows).toHaveLength(50);
        await message({ type: "reload" });
        await until(() => view().error !== null);
        expect([view().error, prs().open.rows.length]).toMatchObject([OFFLINE, 50]);
        net.offline = false;
        await message({ type: "reload" });
        await until(() => prs().open.more === null);
        expect([view().error, prs().open.rows.length, github.api.asked.at(-1)]).toEqual([null, 55, { owner: "acme", name: "web", open: "50" }]);
    });

    it("drops an answer that a newer request, or a change of token, replaced", async () => {
        const github = privateGithub();
        const { message, view } = await signedIn(github);
        github.api.hold();
        await message({ type: "repo", owner: "acme", name: "billing" });
        await message({ type: "back" });
        await message({ type: "repo", owner: "acme", name: "web" });
        // The newer repository's request answers first, the older one's after it.
        await until(() => github.api.asked.some((v) => "name" in v && v.name === "web"));
        github.api.release("newest");
        await until(() => shows(view, "repo", (v) => v.repo.prs.status === "ready"));
        github.api.release();
        await wait(30);
        expect(viewIn(view, "repo").repo).toMatchObject({ owner: "acme", name: "web", private: false });
        expect(prsOf(view)().open.total).toBe(55);

        // The list asked for under the old token answers last, from before the new repository: it is dropped.
        await message({ type: "back" });
        github.api.hold();
        const asked = github.api.asked.length;
        await message({ type: "reload" });
        await until(() => github.api.asked.length > asked);
        // Read again, the list keeps its rows on screen.
        expect(viewIn(view, "start").repos).toMatchObject({ status: "ready", total: 4 });
        github.api.repos.push({ owner: "mira", name: "dotfiles", private: false, prs: [] });
        await message({ type: "token" });
        await until(() => view().access.busy === null);
        await message({ type: "remove-token" });
        await until(() => view().access.state === "none");
        await message({ type: "save-token", token: TOKEN });
        await until(() => view().phase === "start" && view().access.state === "saved");
        // A new token may see other repositories: its list starts from loading.
        expect(viewIn(view, "start").repos).toEqual({ status: "loading" });
        github.api.release("newest");
        await until(() => shows(view, "start", (v) => v.repos?.status === "ready"));
        github.api.release();
        await wait(30);
        expect(viewIn(view, "start").repos).toMatchObject({ status: "ready", total: 5 });
        // The start view, shown again within the minute, keeps the newer list and asks GitHub for none.
        await message({ type: "repo", owner: "mira", name: "dotfiles" });
        await message({ type: "back" });
        expect(viewIn(view, "start").repos).toMatchObject({ status: "ready", total: 5 });
        expect(github.api.asked.filter((v) => !("owner" in v))).toHaveLength(3);
    });

    it("says when the token can't read PRs: a notice over repositories without counts, a repository's PRs as a failure, and both read again on Try again", async () => {
        const github = privateGithub();
        github.api.readPrs(false);
        const { message, view } = await signedIn(github);
        const notice = told({ kind: "no-access", sso: false });
        expect(viewIn(view, "start").repos).toMatchObject({ status: "ready", notice, total: 4 });
        expect(readyRepos(view).rows.map((r) => r.open)).toEqual([null, null, null, null]);
        await message({ type: "repo", owner: "acme", name: "billing" });
        await until(() => shows(view, "repo", (v) => v.repo.prs.status === "failed"));
        expect(viewIn(view, "repo").repo.prs).toEqual({ status: "failed", failure: notice });
        // Edit token, then Back, comes back to this repository.
        await message({ type: "token" });
        await until(() => view().access.busy === null);
        await message({ type: "back" });
        expect(view()).toMatchObject({ phase: "repo", repo: { owner: "acme", name: "billing" } });
        github.api.readPrs(true);
        await message({ type: "reload" });
        await until(() => shows(view, "repo", (v) => v.repo.prs.status === "ready"));
        await message({ type: "back" });
        await message({ type: "reload" });
        await until(() => shows(view, "start", (v) => v.repos?.status === "ready" && v.repos.notice === null));
        expect(readyRepos(view).rows.map((r) => r.open)).toEqual([3, 55, 0, 0]);
    });

    it("says why a list can't be read: GitHub out of reach, and a repository it can't find; read again and failing, a list keeps its rows", async () => {
        const github = privateGithub();
        const net = { offline: true };
        const fetch = github.fetch;
        github.fetch = async (url, init) => {
            if (net.offline && url === "https://api.github.com/graphql") throw new TypeError("Failed to fetch");
            return fetch(url, init);
        };
        const { message, view, views } = await signedIn(github);
        expect(viewIn(view, "start").repos).toEqual({ status: "failed", failure: told({ kind: "network" }) });
        net.offline = false;
        await message({ type: "reload" });
        await until(() => shows(view, "start", (v) => v.repos?.status === "ready"));

        // Read again, each list keeps its rows on screen, never loading, and when GitHub is out of reach the line under the field says why.
        const since = (from: number) => views().slice(from);
        net.offline = true;
        const fromStart = views().length;
        await message({ type: "reload" });
        await until(() => view().error !== null);
        expect(view()).toMatchObject({ phase: "start", error: OFFLINE, repos: { status: "ready", total: 4 } });
        expect(since(fromStart).some((v) => v.phase === "start" && v.repos?.status === "loading")).toBe(false);
        net.offline = false;
        await message({ type: "repo", owner: "acme", name: "billing" });
        await until(() => shows(view, "repo", (v) => v.repo.prs.status === "ready"));
        net.offline = true;
        const fromRepo = views().length;
        await message({ type: "reload" });
        await until(() => view().error !== null);
        expect(view()).toMatchObject({ phase: "repo", error: OFFLINE, repo: { owner: "acme", name: "billing", prs: { status: "ready", open: { total: 3 } } } });
        expect(since(fromRepo).some((v) => v.phase === "repo" && v.repo.prs.status === "loading")).toBe(false);
        net.offline = false;

        await message({ type: "back" });
        await message({ type: "repo", owner: "acme", name: "payments" });
        await until(() => shows(view, "repo", (v) => v.repo.prs.status === "failed"));
        expect(viewIn(view, "repo").repo.prs).toEqual({
            status: "failed",
            failure: listAnnotationOf({ kind: "not-found", token: "sent" }, { now: Date.now() }),
        });
        // With the token removed there, Back goes to the start view: there is no list to go back to.
        await message({ type: "token" });
        await until(() => view().access.busy === null);
        await message({ type: "remove-token" });
        await until(() => view().access.state === "none");
        await message({ type: "back" });
        expect(view()).toMatchObject({ phase: "start", repos: null });
    });
});

describe("rebuilding a board, and opening or picking up one beside another", () => {
    /** An open and a rebuild each read and parse the PR. */
    const SLOW = 30_000;

    /**
     * hono#5513 opened from a fake GitHub whose requests are counted; `answer` changes what GitHub says from then on,
     * and `hold` keeps its API answers back until `release`. excalidraw#12237 can be opened beside it, from a GitHub of
     * its own. `extra` gets the host once it is made, for commands that act on it.
     */
    const opened = async (options: { extra?: (host: () => ReturnType<typeof fakeHost>) => Handlers } = {}) => {
        const net = fakeFetch("hono-5513.json");
        const other = fakeFetch("excalidraw-12237.json");
        const github: { pull: ((url: string) => Response | null) | null } = { pull: null };
        const held = gate();
        serveFetch(async (url: string) => {
            if (url.includes("/excalidraw/excalidraw/")) return other.fetch(url);
            if (url.startsWith("https://api.github.com/")) await held.pass();
            return github.pull?.(url) ?? net.fetch(url);
        });
        const made: { host: Host | null } = { host: null };
        const booted = await boot({ extra: options.extra?.(() => present(made.host, "the host")) });
        made.host = booted.host;
        await booted.openHono(SLOW);
        const api = () => net.requests.filter((url) => url.startsWith("https://api.github.com/")).length;
        const jsdelivr = () => net.requests.filter((url) => url.startsWith("https://cdn.jsdelivr.net/")).length;
        return {
            ...booted,
            net,
            api,
            jsdelivr,
            excalidrawApi: () => other.requests.filter((url) => url.startsWith("https://api.github.com/")).length,
            answer: (f: (url: string) => Response | null) => (github.pull = f),
            hold: held.close,
            release: held.open,
        };
    };
    /** A board's PR card, by its PR: two boards may share the canvas. */
    const prCardOf = (host: Host, pr: string) => {
        const { id, rect } = present(host.marks().find(({ mark }) => mark.pr === pr && isCardMark(mark) && mark.pin === "pr"), `${pr}'s PR card`);
        return { id, at: { x: rect.x + 20, y: rect.y + 20 } };
    };
    const EXCALIDRAW = "https://github.com/excalidraw/excalidraw/pull/12237";
    const reading = (view: () => PanelView, label: string) => () => shows(view, "reading", (v) => v.shortRef === label);
    /** A click on a board's PR card, and the panel on that board. */
    const go = async ({ host, view, click }: Booted, pr: string) => {
        const card = prCardOf(host, pr);
        await click([card.id], card.at);
        await until(reading(view, pr), SLOW);
    };
    /** hono#5513 opened, then excalidraw#12237 beside it, then a click back on hono's board. */
    const beside = async () => {
        const env = await opened();
        await env.message({ type: "back" });
        await env.message({ type: "open", url: EXCALIDRAW });
        await until(reading(env.view, "excalidraw/excalidraw#12237"), SLOW);
        await go(env, "honojs/hono#5513");
        return env;
    };
    const gone = (url: string) => (url.startsWith("https://api.github.com/repos/honojs/") ? new Response("{}", { status: 404 }) : null);
    const flights = (host: ReturnType<typeof fakeHost>) => host.calls.filter((c) => c.type === "command:camera:fly-to-rect").length;

    it("reads GitHub again past the stored copy, saying the step under way, pins the new board at the old PR card's corner, then removes only the old board", async () => {
        const { host, message, view, api, jsdelivr } = await opened();
        const before = ours(host);
        const prId = present(cardsOf(host).get("pr")).id;
        // The reader moved the PR card, and drew a note of their own beside the board.
        Object.assign(present(host.elements.get(prId)).rect, { x: 5000, y: 3000 });
        host.add({ type: "text", drawdyElementId: "readers-note", x: 5100, y: 2900, text: "check this", fontSize: 16, color: "#1e1e1e" });
        const [apiBefore, jsdelivrBefore, from, flown, shown] = [api(), jsdelivr(), host.calls.length, flights(host), host.views().length];
        await message({ type: "rebuild" });
        await until(() => flights(host) > flown, SLOW);
        const scene = host.calls.slice(from).filter((c) => /^command:scene:(add|remove|update)-/.test(c.type));
        expect(scene.map((c) => c.type)).toEqual(["command:scene:add-drawdy-elements", "command:scene:remove-drawdy-elements"]);
        expect([...present(host.requestsOf("command:scene:remove-drawdy-elements").at(-1), "the removal").drawdyElementIds].sort()).toEqual([...before].sort());
        expect([api() - apiBefore, jsdelivr() - jsdelivrBefore]).toEqual([2, 0]);
        expect(host.elements.has("readers-note")).toBe(true);
        expect(ours(host).some((id) => before.includes(id))).toBe(false);
        const pr = present(cardsOf(host).get("pr"));
        expect([pr.rect.x, pr.rect.y]).toEqual([5000, 3000]);
        expect(cardsOf(host).size).toBe(10);
        expect(view()).toMatchObject({ phase: "reading", error: null, rebuilding: null, rebuildCost: null, card: { kind: "pr" } });
        // The reading view says the step under way, the old board read meanwhile.
        const views = host.views().slice(shown);
        expect(views.every((v) => v.phase === "reading")).toBe(true);
        expect(uniq(views.filter((v) => isIn(v, "reading")).map((v) => v.rebuilding))).toEqual(expect.arrayContaining(["Reading the PR", "Reading 4 changed files", "Pinning 10 cards"]));
    }, SLOW);

    it("leaves the old board as it was when GitHub can't be read, says why in the reading view, and clears it at the next step", async () => {
        const { host, message, view, answer } = await opened();
        const before = new Map([...host.elements].map(([id, e]) => [id, { ...e.rect }]));
        answer((url) => (url.startsWith("https://api.github.com/") ? new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } }) : null));
        const from = host.calls.length;
        await message({ type: "rebuild" });
        await until(() => view().error !== null, SLOW);
        const limited = rebuildFailureOf({ kind: "rate-limited", resetAt: null, token: "none" }, { now: Date.now() });
        expect(view()).toMatchObject({ phase: "reading", rebuilding: null, error: limited, card: { kind: "pr" } });
        expect(host.calls.slice(from).filter((c) => /^command:scene:(add|remove|update)-/.test(c.type))).toEqual([]);
        expect(new Map([...host.elements].map(([id, e]) => [id, { ...e.rect }]))).toEqual(before);
        await message({ type: "next" });
        await wait(20);
        expect(view().error).toBeNull();
    }, SLOW);

    it("leaves the old board when the new one can't be pinned", async () => {
        const canvas = { full: false };
        const { host, message, view } = await opened({
            extra: (made) => ({
                "command:scene:add-drawdy-elements": (req) => {
                    if (canvas.full) throw new Error("no room");
                    made().add(...req.elements);
                    return undefined;
                },
            }),
        });
        canvas.full = true;
        const before = ours(host);
        await message({ type: "rebuild" });
        await until(() => view().error !== null, SLOW);
        expect(view()).toMatchObject({ phase: "reading", error: rebuildFailureOf(inWords("Couldn't pin the board. Try again."), { now: Date.now(), step: "pin" }) });
        expect(ours(host).sort()).toEqual(before.sort());
    }, SLOW);

    it("keeps reading the rebuilt board, at its new head commit, when Drawdy reports the old board's removal", async () => {
        const removal: { removed: string[]; deliver: (event: DriverSubscriptionEvent) => Promise<void> } = { removed: [], deliver: async () => undefined };
        // Drawdy tells the driver of the removal, as of any, before the command itself answers.
        const { host, message, view, answer, handle } = await opened({
            extra: (made) => ({
                "command:scene:remove-drawdy-elements": (req) => {
                    const gone = made().marks().filter((e) => req.drawdyElementIds.includes(e.id));
                    made().remove(...gone.map((e) => e.id));
                    removal.removed = gone.map((e) => e.id);
                    void removal.deliver({ type: "subscription:scene:elements-removed", subscriptionId: "t", body: { drawdyElements: gone.map(({ id, schema }) => ({ id, meta: schema.meta })), properties: ["meta"] } });
                    return { removed: gone.length };
                },
            }),
        });
        removal.deliver = handle;
        // New commits since: GitHub answers with another head, whose files read as before.
        const saved = readSaved("hono-5513.json");
        const head = saved.pull.head.sha;
        const newer = "f".repeat(40);
        const pulls = "https://api.github.com/repos/honojs/hono/pulls/5513";
        answer((url) => (url === pulls ? new Response(JSON.stringify({ ...saved.pull, head: { ...saved.pull.head, sha: newer } }), { headers: { "x-ratelimit-remaining": "57" } }) : null));
        const net = globalThis.fetch;
        serveFetch(async (url: string) => net(url.replace(newer, head)));
        const flown = flights(host);
        await message({ type: "rebuild" });
        await until(() => flights(host) > flown, SLOW);
        await wait(50);
        expect(removal.removed.length).toBeGreaterThan(0);
        expect(view()).toMatchObject({ phase: "reading", error: null, card: { kind: "pr" } });
        expect(new Set(host.marks().map((e) => e.mark.sha))).toEqual(new Set([newer]));
        // The rebuilt board lands at the overview: the description, then #dispatch().
        expect(viewIn(view, "reading").current).toBe(0);
        for (const step of [1, 2]) {
            await message({ type: "next" });
            await until(() => shows(view, "reading", (v) => v.current === step));
        }
        expect(viewIn(view, "reading").card).toMatchObject({ name: "#dispatch()" });
    }, SLOW);

    it("runs one rebuild at a time: a second press, at once or 120 ms later, is refused while one runs", async () => {
        const { host, message, view, api, hold, release } = await opened();
        const [apiBefore, from, flown] = [api(), host.calls.length, flights(host)];
        hold();
        await message({ type: "rebuild" });
        await message({ type: "rebuild" });
        await wait(120);
        await message({ type: "rebuild" });
        release();
        await until(() => flights(host) > flown, SLOW);
        await wait(200);
        const scene = host.calls.slice(from).filter((c) => /^command:scene:(add|remove)-/.test(c.type));
        expect(scene.map((c) => c.type)).toEqual(["command:scene:add-drawdy-elements", "command:scene:remove-drawdy-elements"]);
        expect([api() - apiBefore, flights(host) - flown, viewIn(view, "reading").rebuilding]).toEqual([2, 1, null]);
    }, SLOW);

    it("lands silently after Back: the start view and the camera stay, and a click on the new board reads it", async () => {
        const { host, message, view, click, hold, release } = await opened();
        hold();
        await message({ type: "rebuild" });
        await message({ type: "back" });
        const [from, flown] = [host.calls.length, flights(host)];
        release();
        await until(() => host.calls.slice(from).some((c) => c.type === "command:scene:remove-drawdy-elements"), SLOW);
        await wait(50);
        expect([view().phase, flights(host) - flown]).toEqual(["start", 0]);
        const compose = present(cardsOf(host).get("src/compose.ts:18"));
        await click([compose.id], { x: compose.rect.x + 40, y: compose.rect.y + 20 });
        await wait(20);
        expect(view()).toMatchObject({ phase: "reading", card: { name: "compose()" }, rebuilding: null });
    }, SLOW);

    it("opens another pull request at once while a rebuild waits on GitHub, naming the rebuild on its toolbar's line, and the rebuild lands silently", async () => {
        const { host, message, view, hold, release } = await opened();
        const old = new Set([...host.elements.keys()]);
        hold();
        await message({ type: "rebuild" });
        await message({ type: "back" });
        await message({ type: "open", url: EXCALIDRAW });
        // excalidraw opens, board and all, while hono's rebuild still waits for GitHub.
        await until(reading(view, "excalidraw/excalidraw#12237"), SLOW);
        expect(viewIn(view, "reading").rebuilding).toBe("honojs/hono#5513 · Reading the PR");
        const flown = flights(host);
        release();
        await until(() => shows(view, "reading", (v) => v.rebuilding === null), SLOW);
        await wait(50);
        expect([viewIn(view, "reading").shortRef, flights(host) - flown]).toEqual(["excalidraw/excalidraw#12237", 0]);
        expect([...host.elements.keys()].filter((id) => old.has(id))).toEqual([]);
    }, SLOW);

    it("says why a rebuild failed: on its board's line until a click moves the panel to another board, or on that board's line when the reader went there while it ran, until their next action", async () => {
        const env = await beside();
        const { host, message, view, answer, hold, release } = env;
        const before = [...host.elements.keys()].sort();
        answer(gone);
        await message({ type: "rebuild" });
        await until(() => view().error !== null, SLOW);
        const missing: GithubFailure = { kind: "not-found", token: "none" };
        const lost = rebuildFailureOf(missing, { now: Date.now() });
        expect(view()).toMatchObject({ shortRef: "honojs/hono#5513", error: lost, rebuilding: null });
        await go(env, "excalidraw/excalidraw#12237");
        expect(view().error).toBeNull();
        answer(() => null);
        await go(env, "honojs/hono#5513");
        hold();
        await message({ type: "rebuild" });
        await go(env, "excalidraw/excalidraw#12237");
        answer(gone);
        release();
        await until(() => shows(view, "reading", (v) => v.rebuilding === null), SLOW);
        expect(view()).toMatchObject({ shortRef: "excalidraw/excalidraw#12237", error: rebuildFailureOf(missing, { now: Date.now() }, "honojs/hono#5513") });
        expect([...host.elements.keys()].sort()).toEqual(before);
        await message({ type: "next" });
        await wait(20);
        expect(view().error).toBeNull();
    }, SLOW);

    it("keeps a click on another board from taking over an open under way: the open keeps its tag, and lands", async () => {
        const env = await opened();
        const { host, message, view, click, excalidrawApi } = env;
        await message({ type: "back" });
        await message({ type: "open", url: EXCALIDRAW });
        await until(reading(view, "excalidraw/excalidraw#12237"), SLOW);
        await go(env, "honojs/hono#5513");
        await message({ type: "back" });
        // hono#5513 opens again, every request for it held; the reader clicks excalidraw's board, whose review this view doesn't hold.
        const fetch = globalThis.fetch;
        const held = deferred<void>();
        serveFetch(async (url: string) => {
            if (url.includes("/honojs/hono/")) await held.promise;
            return fetch(url);
        });
        await message({ type: "open", url: HONO });
        await until(() => view().phase === "loading");
        const asked = excalidrawApi();
        const card = prCardOf(host, "excalidraw/excalidraw#12237");
        await click([card.id], card.at);
        await wait(50);
        expect([viewIn(view, "loading").shortRef, excalidrawApi() - asked]).toEqual(["honojs/hono#5513", 0]);
        held.resolve();
        await until(reading(view, "honojs/hono#5513"), SLOW);
    }, 60_000);

    /** hono#5513 opened, then excalidraw#12237 beside it; hono's PR gone from GitHub, a click on its board fails to pick it up, on the loading view. */
    const failedPickUp = async () => {
        const env = await opened();
        await env.message({ type: "back" });
        await env.message({ type: "open", url: EXCALIDRAW });
        await until(reading(env.view, "excalidraw/excalidraw#12237"), SLOW);
        env.answer(gone);
        const hono = prCardOf(env.host, "honojs/hono#5513");
        await env.click([hono.id], hono.at);
        await until(() => shows(env.view, "loading", (v) => v.shortRef === "honojs/hono#5513" && v.failure !== null), SLOW);
        return env;
    };

    it("logs a failed pick-up once", async () => {
        const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
        await failedPickUp();
        const notFound = (args: unknown[]) => args.some((a) => isPlainObject(a) && a.kind === "not-found");
        expect([...warn.mock.calls, ...error.mock.calls].filter(notFound)).toHaveLength(1);
    }, 60_000);

    it("says why a click's pick-up failed on its loading view when Drawdy refuses the board's read after GitHub answered", async () => {
        const env = await opened();
        const { message, view, hold, release, api, host } = env;
        await message({ type: "back" });
        await message({ type: "open", url: EXCALIDRAW });
        await until(reading(view, "excalidraw/excalidraw#12237"), SLOW);
        hold();
        const hono = prCardOf(host, "honojs/hono#5513");
        await env.click([hono.id], hono.at);
        await until(() => shows(view, "loading", (v) => v.shortRef === "honojs/hono#5513"), SLOW);
        host.refuse("command:scene:get-drawdy-elements");
        const asked = api();
        release();
        await until(() => api() > asked, SLOW);
        await until(() => shows(view, "loading", (v) => v.failure !== null), SLOW);
        expect(viewIn(view, "loading")).toMatchObject({ shortRef: "honojs/hono#5513", error: null, failure: told(refusedOf("command:scene:get-drawdy-elements")) });
        // A SLOW for each of three reads that parse their PR: two opens, then the pick-up's.
    }, 3 * SLOW);

    it("picks up the board the reader clicks after a pick-up failed", async () => {
        const env = await failedPickUp();
        await go(env, "excalidraw/excalidraw#12237");
    }, 60_000);

    it("picks the board up again from the panel's button after a pick-up failed", async () => {
        const env = await failedPickUp();
        env.answer(() => null);
        await env.openPanel();
        await until(reading(env.view, "honojs/hono#5513"), SLOW);
    }, 60_000);

    it("reads the board clicked last when a click comes while a pick-up runs: the first pick-up's answer counts for nothing", async () => {
        const env = await opened();
        const { message, view, hold, release, api } = env;
        await message({ type: "back" });
        await message({ type: "open", url: EXCALIDRAW });
        await until(reading(view, "excalidraw/excalidraw#12237"), SLOW);
        hold();
        const hono = prCardOf(env.host, "honojs/hono#5513");
        await env.click([hono.id], hono.at);
        await until(() => shows(view, "loading", (v) => v.shortRef === "honojs/hono#5513"), SLOW);
        await go(env, "excalidraw/excalidraw#12237");
        const asked = api();
        release();
        await until(() => api() > asked, SLOW);
        await wait(200);
        expect(viewIn(view, "reading").shortRef).toBe("excalidraw/excalidraw#12237");
    }, 60_000);

    it("lets an open pressed while the panel's button reads the board run: nothing is picked up, nor read from GitHub", async () => {
        const env = await failedPickUp();
        const { host, message, view, openPanel, answer, api } = env;
        answer(() => null);
        // The panel's button reads the board, which answers only once excalidraw#12237 has begun to open.
        const board = host.holdNext("command:scene:get-drawdy-elements", (req) => !req.drawdyElementIds);
        await openPanel();
        await message({ type: "open", url: EXCALIDRAW });
        const asked = api();
        board();
        await until(reading(view, "excalidraw/excalidraw#12237"), SLOW);
        await wait(200);
        expect([viewIn(view, "reading").shortRef, api() - asked]).toEqual(["excalidraw/excalidraw#12237", 0]);
    }, 60_000);

    it("keeps an open begun while a click's pick-up reads the board's marks: the pick-up doesn't land over it", async () => {
        const env = await opened();
        const { host, message, view, answer } = env;
        await message({ type: "back" });
        await message({ type: "open", url: EXCALIDRAW });
        await until(reading(view, "excalidraw/excalidraw#12237"), SLOW);
        // A click on hono's board picks it up; reading its marks answers only once hono#5513 has begun to open, and failed.
        const marks = host.holdNext("command:scene:get-drawdy-elements", (req) => !req.drawdyElementIds);
        const reads = host.requestsOf("command:scene:get-drawdy-elements").length;
        const hono = prCardOf(host, "honojs/hono#5513");
        await env.click([hono.id], hono.at);
        await until(() => host.requestsOf("command:scene:get-drawdy-elements").slice(reads).some((req) => !req.drawdyElementIds), SLOW);
        answer(gone);
        await message({ type: "open", url: HONO });
        await until(() => shows(view, "loading", (v) => v.failure !== null), SLOW);
        marks();
        await wait(200);
        expect([viewIn(view, "loading").warnings, viewIn(view, "loading").failure]).toEqual([[], NOT_FOUND]);
    }, 60_000);

    it("reads nothing for an open cancelled while it waited for its board's rebuild", async () => {
        const { host, message, view, hold, release, api } = await opened();
        const apiBefore = api();
        hold();
        await message({ type: "rebuild" });
        await message({ type: "open", url: HONO });
        expect(view().phase).toBe("loading");
        await message({ type: "back" });
        const from = host.calls.length;
        release();
        // The rebuild lands on the start view, which doesn't show it: its new board replaces the old one.
        await until(() => host.calls.slice(from).some((c) => c.type === "command:scene:remove-drawdy-elements"), SLOW);
        await wait(200);
        // The rebuild's PR and file list, and nothing for the open.
        expect([view().phase, api() - apiBefore]).toEqual(["start", 2]);
    }, 60_000);

    it("stays on another board the reader clicked while the rebuild ran", async () => {
        const env = await beside();
        const { host, message, view, hold, release } = env;
        hold();
        await message({ type: "rebuild" });
        await go(env, "excalidraw/excalidraw#12237");
        const flown = flights(host);
        release();
        await until(() => shows(view, "reading", (v) => v.rebuilding === null), SLOW);
        await wait(50);
        expect([viewIn(view, "reading").shortRef, view().error, flights(host) - flown]).toEqual(["excalidraw/excalidraw#12237", null, 0]);
    }, SLOW);

    it("picks up the newest of two boards of one pull request, stacked by a reload between a rebuild's add and its removal", async () => {
        const saved = readSaved("hono-5513.json");
        const head = saved.pull.head.sha;
        const pulls = "https://api.github.com/repos/honojs/hono/pulls/5513";
        const net = fakeFetch("hono-5513.json");
        const github = { head };
        serveFetch(async (url: string) =>
            url === pulls
                ? new Response(JSON.stringify({ ...saved.pull, head: { ...saved.pull.head, sha: github.head } }), { headers: { "x-ratelimit-remaining": "57" } })
                : net.fetch(url.replace(github.head, head)));
        const first = await boot();
        await first.openHono(SLOW);
        // The same commit, and new commits since: either way the newer board, added last, 3,000 to the right, is the one read.
        for (const sha of [head, "f".repeat(40)]) {
            github.head = sha;
            const { host, openPanel, view, message } = await reload(first);
            host.adopt(...first.host.marks().map(({ id, mark, schema, rect }): [string, HostElement] => [`${id}-new`, { rect: { ...rect, x: rect.x + 3000 }, schema: { ...schema, meta: { ...schema.meta, prBlackboard: { ...mark, sha } } } }]));
            await openPanel();
            await until(() => view().phase === "reading", SLOW);
            expect(view()).toMatchObject({ phase: "reading", error: null, card: { kind: "pr" } });
            const flown = host.requestsOf("command:camera:fly-to-rect").length;
            await message({ type: "next" });
            await until(() => host.requestsOf("command:camera:fly-to-rect").length > flown, SLOW);
            const flight = present(host.requestsOf("command:camera:fly-to-rect")[flown], "the flight to #dispatch()");
            expect([viewIn(view, "reading").card, flight.rect.x > 2000]).toEqual([expect.objectContaining({ name: "#dispatch()" }), true]);
        }
    }, SLOW);
});

describe("clearing a board", () => {
    /** An open reads and parses the PR. */
    const SLOW = 30_000;

    /**
     * hono#5513 opened, its review kept in a storage of its own and GitHub's requests counted. Drawdy tells the driver
     * of each removal, as of any, before the command answers; `undo` puts the last removal back, as Drawdy's undo does.
     * `hold` keeps GitHub's API answers back until `release`.
     */
    const opened = async () => {
        const net = fakeFetch("hono-5513.json");
        const held = gate();
        serveFetch(async (url: string) => {
            if (url.startsWith("https://api.github.com/")) await held.pass();
            return net.fetch(url);
        });
        /** The host once made, its runtime's handler, and the last removal's elements, for `undo`. */
        const board: { host: Host | null; deliver: (event: DriverSubscriptionEvent) => Promise<void>; last: DrawdyElementSchema[] } = { host: null, deliver: async () => undefined, last: [] };
        const booted = await boot({
            extra: {
                ...keptStorage(),
                "command:scene:remove-drawdy-elements": (req) => {
                    const host = present(board.host, "the host");
                    const gone = host.marks().filter((e) => req.drawdyElementIds.includes(e.id));
                    board.last = gone.map((e) => e.schema);
                    host.remove(...gone.map((e) => e.id));
                    void board.deliver({ type: "subscription:scene:elements-removed", subscriptionId: "t", body: { drawdyElements: gone.map(({ id, schema }) => ({ id, meta: schema.meta })), properties: ["meta"] } });
                    return { removed: gone.length };
                },
            },
        });
        board.host = booted.host;
        board.deliver = booted.handle;
        await booted.openHono(SLOW);
        const requests = (host: string) => net.requests.filter((url) => url.startsWith(`https://${host}/`)).length;
        return {
            ...booted,
            requests,
            undo: () => booted.host.add(...board.last),
            hold: held.close,
            release: held.open,
        };
    };
    const scene = (host: ReturnType<typeof fakeHost>, from: number) => host.calls.slice(from).filter((c) => /^command:(scene:(add|remove|update)-|kv-storage:delete|camera:fly)/.test(c.type));

    it("takes the board's cards, lines and labels off in one removal, leaves the reader's note and the camera, goes back to the start view, and comes back with one undo", async () => {
        const { host, message, view, click, undo } = await opened();
        const before = ours(host);
        host.add({ type: "text", drawdyElementId: "readers-note", x: 40, y: -200, text: "check this", fontSize: 16, color: "#1e1e1e" });
        expect(view()).toMatchObject({ phase: "reading", cards: 10 });
        const from = host.calls.length;
        await message({ type: "clear" });
        await until(() => view().phase === "start");
        await wait(20);
        const calls = scene(host, from);
        expect(calls.map((c) => c.type)).toEqual(["command:scene:remove-drawdy-elements"]);
        expect([...present(host.requestsOf("command:scene:remove-drawdy-elements")[0], "the removal").drawdyElementIds].sort()).toEqual([...before].sort());
        expect([...host.elements.keys()]).toEqual(["readers-note"]);
        // Drawdy's report of the removal is known for the clear's own: the board isn't read again for it, and the start view stays.
        const removal = host.calls.findIndex((c) => c.type === "command:scene:remove-drawdy-elements");
        expect(host.calls.slice(removal).map((c) => c.type)).not.toContain("command:scene:get-drawdy-elements");
        const start = viewIn(view, "start");
        expect([start.error, ["shortRef", "pr", "cards"].filter((field) => field in start)]).toEqual([null, []]);
        // Undone, a click on one of its cards reads it again.
        undo();
        const card = present(cardsOf(host).get("src/compose.ts:18"));
        await click([card.id], { x: card.rect.x + 40, y: card.rect.y + 20 });
        await until(() => view().phase === "reading");
        expect(view()).toMatchObject({ phase: "reading", error: null, cards: 10, card: { name: "compose()" } });
    }, SLOW);

    it("keeps the review stored, so opening the PR again reads only the PR from GitHub and pins it anew", async () => {
        const { host, message, view, requests } = await opened();
        await message({ type: "clear" });
        await until(() => view().phase === "start");
        const [api, raw, jsdelivr, from] = [requests("api.github.com"), requests("raw.githubusercontent.com"), requests("cdn.jsdelivr.net"), host.calls.length];
        await message({ type: "open", url: HONO });
        await until(() => view().phase === "reading" && host.calls.slice(from).some((c) => c.type === "command:camera:fly-to-rect"), SLOW);
        expect([requests("api.github.com") - api, requests("raw.githubusercontent.com") - raw, requests("cdn.jsdelivr.net") - jsdelivr]).toEqual([1, 0, 0]);
        expect(scene(host, from).filter((c) => c.type === "command:scene:add-drawdy-elements")).toHaveLength(1);
        expect(view()).toMatchObject({ phase: "reading", error: null, cards: 10, card: { kind: "pr" } });
    }, SLOW);

    it("is refused while a rebuild runs, and the rebuild lands", async () => {
        const { host, message, view, hold, release } = await opened();
        hold();
        const from = host.calls.length;
        await message({ type: "rebuild" });
        await message({ type: "clear" });
        await wait(50);
        expect(scene(host, from)).toEqual([]);
        expect(view()).toMatchObject({ phase: "reading", rebuilding: "Reading the PR" });
        release();
        await until(() => shows(view, "reading", (v) => v.rebuilding === null) && scene(host, from).some((c) => c.type === "command:camera:fly-to-rect"), SLOW);
        expect(scene(host, from).map((c) => c.type)).toEqual(["command:scene:add-drawdy-elements", "command:scene:remove-drawdy-elements", "command:camera:fly-to-rect"]);
        expect(view()).toMatchObject({ phase: "reading", error: null, cards: 10 });
    }, SLOW);
});

describe("Drawdy refusing a command", () => {
    const SLOW = 30_000;
    const READ = refusedOf("command:scene:get-drawdy-elements");
    /** Drawdy's refusal as the panel's notice: what PR Blackboard can't do, the panel adding where to turn the permission on. */
    const NOTICE = lineOf(told(READ), "action");

    it("says so in a notice on the start view when the panel can't read the board, and fails an open at its step, asking for the permission", async () => {
        const booted = await boot({ panel: false });
        const { host, message, view, openPanel } = booted;
        const allow = host.refuse("command:scene:get-drawdy-elements");
        await openPanel();
        expect(view()).toMatchObject({ phase: "start", error: NOTICE });
        await message({ type: "open", url: HONO });
        await until(() => shows(view, "loading", (v) => v.failure !== null), SLOW);
        expect(viewIn(view, "loading").failure).toEqual(told(READ));
        expect(host.calls.map((c) => c.type)).not.toContain("command:scene:add-drawdy-elements");
        allow();
    }, SLOW);

    it("fails an open at pinning, asking for the permission, and logs the refusal once, when it may not add cards", async () => {
        const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
        const { host, message, view } = await boot();
        const add = refusedOf("command:scene:add-drawdy-elements");
        host.refuse(add.command);
        await message({ type: "open", url: HONO });
        await until(() => shows(view, "loading", (v) => v.failure !== null), SLOW);
        expect(viewIn(view, "loading").failure).toEqual(told(add));
        expect(error.mock.calls.filter((args) => args.some((a) => isPlainObject(a) && a.kind === "refused"))).toEqual([["[pr-blackboard]", add]]);
    }, SLOW);

    it("keeps the board when it may not take it off, and says why on the reading view's line", async () => {
        const booted = await boot();
        await booted.openHono(SLOW);
        const { host, message, view } = booted;
        const before = [...host.elements.keys()];
        host.refuse("command:scene:remove-drawdy-elements");
        await message({ type: "clear" });
        await until(() => view().error !== null);
        expect(view()).toMatchObject({ phase: "reading", cards: 10, error: lineOf(told(refusedOf("command:scene:remove-drawdy-elements")), "action") });
        expect([...host.elements.keys()]).toEqual(before);
    }, SLOW);

    it("keeps the reading view when it may not read the board again after a card was removed, and says why", async () => {
        const booted = await boot();
        await booted.openHono(SLOW);
        const { host, handle, view } = booted;
        const card = present(host.marks().find((e) => isCardMark(e.mark)), "a card");
        host.remove(card.id);
        host.refuse("command:scene:get-drawdy-elements");
        await handle({ type: "subscription:scene:elements-removed", subscriptionId: "t", body: { drawdyElements: [{ id: card.id, meta: card.schema.meta }], properties: ["meta"] } });
        await until(() => view().error !== null);
        expect(view()).toMatchObject({ phase: "reading", error: NOTICE });
    }, SLOW);

    it("picks the board up from the panel's button once the board may be read again", async () => {
        const first = await boot();
        await first.openHono(SLOW);
        const { host, view, openPanel } = await reload(first);
        const allow = host.refuse("command:scene:get-drawdy-elements");
        await openPanel();
        expect(view()).toMatchObject({ phase: "start", error: NOTICE });
        allow();
        await openPanel();
        await until(() => shows(view, "reading", (v) => v.cards === 10), SLOW);
    }, 2 * SLOW);
});

describe("the description, lexed once", () => {

    it("is lexed once on this thread for the board, the panel, the steps and Description", async () => {
        const saved = readSaved("hono-5513.json");
        // A description no other test reads, so no earlier lex is remembered.
        const marker = `Lexed once, ${Date.now()}.`;
        const pulls = "https://api.github.com/repos/honojs/hono/pulls/5513";
        const net = fakeFetch("hono-5513.json");
        serveFetch(async (url: string) =>
            url === pulls ? new Response(JSON.stringify({ ...saved.pull, body: `${saved.pull.body}\n\n${marker}` }), { headers: { "x-ratelimit-remaining": "57" } }) : net.fetch(url));
        const blocks = jest.spyOn(Lexer.prototype, "blockTokens");
        const { message, view, openHono } = await boot();
        await openHono(30_000);
        expect(prCard(view).description).toContain(marker);
        for (const type of ["next", "previous", "description", "start"]) await message({ type });
        await wait(50);
        expect(blocks.mock.calls.filter(([src]) => typeof src === "string" && src.includes(marker))).toHaveLength(1);
    }, 30_000);
});
