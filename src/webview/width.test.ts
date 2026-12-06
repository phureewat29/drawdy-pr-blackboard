/**
 * The panel as Chrome lays it out at Drawdy's 320 × 500, and what its focus, scroll and tooltips do through a change.
 * jsdom has no layout, so these tests run the system Chrome headless and are skipped where it isn't installed.
 */
import { describe, expect, it } from "@jest/globals";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { lexMarkdown, markdownHtml } from "../lib/render/markdown.ts";
import { segments } from "../lib/render/segments.ts";
import type { LoadingView, PanelView, ReadingView, RepoRow, RepoView, StartView } from "../shared/protocol.ts";
import { present } from "../test/result.ts";
import { STYLING } from "../test/styling.ts";
import { loaded } from "../test/suite.ts";
import { webviewHtml } from "./page.ts";

const PAGE = webviewHtml(STYLING.dark, []);

const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PANEL = { width: 320, height: 500 };

const CODE_LINE = `const total = ${Array.from({ length: 20 }, (_, i) => `rate${i}(series${i})`).join(" + ")};`.slice(0, 200);
const LONG_URL = `https://github.com/acme/billing/blob/${"0123456789abcdef".repeat(3)}/src/${"webhook_handler_".repeat(10)}.ts#L1-L200`;
const DESCRIPTION = [
    "Moves the billing webhook onto the new queue.",
    "",
    "```ts",
    CODE_LINE,
    "```",
    "",
    `The whole run: ${LONG_URL}`,
    "",
    "| Benchmark | Before (ms) | After (ms) | Change | Allocations |",
    "|---|---|---|---|---|",
    "| BenchmarkWebhook/events=2000/retries=on | 1,234.56 | 1,111.11 | −10.0 % | 12,345 → 11,111 |",
].join("\n");

const base: ReadingView = {
    phase: "reading",
    warnings: [],
    error: null,
    shortRef: "acme/billing-and-invoicing-service#48213",
    pr: { title: segments("Move the billing webhook onto `queue` and retry failed invoices with exponential backoff"), state: "merged", additions: 18240, deletions: 9512, author: "a-very-long-github-login-name", files: 1234 },
    private: true,
    total: 33,
    cards: 32,
    current: 27,
    hasPrevious: true,
    hasNext: true,
    card: { kind: "pr", description: markdownHtml(lexMarkdown(DESCRIPTION), "page") },
    rebuildCost: null,
    rebuilding: null,
    access: { state: "saved", login: "mira", busy: null, error: null },
    parent: { to: "repo", owner: "acme", name: "billing-and-invoicing-service" },
};
const loadingOf = (view: ReadingView, more: Pick<LoadingView, "loading" | "warnings">): LoadingView => ({
    phase: "loading",
    error: null,
    access: view.access,
    shortRef: view.shortRef,
    failure: null,
    pr: view.pr,
    private: view.private,
    parent: view.parent,
    ...more,
});
const VIEWS: Record<string, PanelView> = {
    description: base,
    // The confirms at their widest: 32 cards, and a rebuild of 3,000 files, 31 of 60 requests.
    "clear confirm": base,
    "rebuild confirm": { ...base, rebuildCost: { files: 3000, requests: 31, limit: 60 } },
    "code card": {
        ...base,
        card: {
            kind: "code",
            pin: "c",
            name: `handle_${"very_long_snake_case_segment_".repeat(4)}request()`,
            status: "NEW",
            where: `src/${"deeply_nested_directory_name/".repeat(5)}handlers_with_a_long_file_name.py · 1,234–5,678`,
            links: [
                { word: "called by", chips: [{ link: "a", name: `Dispatcher.${"route_".repeat(12)}request()`, colour: 0 }] },
                { word: "calls", chips: [{ link: "b", name: `${"x".repeat(90)}()`, colour: 1 }] },
            ],
            canReadAll: true,
        },
    },
    loading: loadingOf(base, {
        loading: [
            { key: "pr", label: "Reading the PR", note: "23 GitHub requests", state: "done", meta: "12.3 s" },
            {
                key: "files",
                label: "Reading 1,234 changed files",
                state: "active",
                meta: "1,233 / 1,234",
                rows: [
                    { label: "packages/excalidraw/components/App.selectionTool.ts", state: "done", file: true },
                    { label: "packages/astro/src/vite-plugin-astro-server/plugin.ts", state: "warning", file: true },
                    { label: `src/${"averyveryverylongfolder/".repeat(2)}${"generated_types_".repeat(4)}module.rs`, state: "active", file: true },
                    { label: "src/a.ts", state: "todo", file: true },
                    { label: "README.md", state: "todo", file: true },
                ],
                more: 1229,
            },
            { key: "link", label: "Finding the lines", state: "todo" },
        ],
        warnings: [{ title: "1,517 files not read", detail: "PR Blackboard reads up to 40 code and 40 test files, so some cards have no lines." }],
    }),
    start: {
        phase: "start",
        error: null,
        access: base.access,
        requests: { left: 6, limit: 5000, low: true, ofToken: true, resets: "11:40 PM" },
        repos: {
            status: "ready",
            notice: null,
            rows: [
                { owner: "acme", name: "billing-and-invoicing-service-with-a-very-long-name", private: true, open: 1234 },
                { owner: "northwind-traders-international", name: "checkout", private: false, open: 7 },
            ],
            total: 2,
            more: null,
        },
    },
    repo: {
        phase: "repo",
        error: null,
        access: base.access,
        repo: {
            owner: "acme",
            name: "billing-and-invoicing-service",
            private: true,
            prs: {
                status: "ready",
                open: { rows: [{ number: 48213, title: segments("A".repeat(120)), author: "a-very-long-github-login-name", state: "draft", when: "opened 12 minutes ago" }], total: 1, more: null },
                closed: { rows: [], total: 1036, more: "idle" },
            },
        },
    },
};

type Box = { left: number; right: number; width: number };

/** Views shown with a control pressed once they are in: the confirms. */
const PRESS: Record<string, string> = { "clear confirm": "clear", "rebuild confirm": "rebuild" };
type Measure = {
    /** How wide the panel's document lays out: wider than the panel means something spills past its right edge. */
    width: number;
    codeScrolls: boolean | null;
    tableScrolls: boolean | null;
    link: { lines: number; right: number } | null;
    /** The right edges of every visible element that holds text or a control, but those in what scrolls sideways. */
    rights: [string, number][];
    files: { text: string; over: boolean }[];
    tools: Record<string, Box>;
    /** An open confirm: its question's lines, each its text's box and its height, and ✓ and ✗; null when none is open. */
    ask: { lines: (Box & { height: number })[]; yes: Box; no: Box } | null;
};

/** Each view in a panel frame of its own, the panel's real page with a stand-in for Drawdy's webview API; each frame posts what it measured once drawn. */
const measure = (): Record<string, Measure> => {
    const attr = (text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
    const probe = (id: string) => `addEventListener("load", () => setTimeout(() => {
        const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width }; };
        const shown = (el) => el && el.getClientRects().length > 0;
        const pre = document.querySelector("#pr-body pre");
        const table = document.querySelector("#pr-body table");
        const link = [...document.querySelectorAll("#pr-body .md-link")].find((a) => a.textContent.startsWith("https://"));
        const ask = document.querySelector(".ask");
        parent.postMessage({ id: ${JSON.stringify(id)}, width: document.documentElement.scrollWidth,
            codeScrolls: shown(pre) ? pre.scrollWidth > pre.clientWidth : null, tableScrolls: shown(table) ? table.scrollWidth > table.clientWidth : null,
            link: shown(link) ? { lines: link.getClientRects().length, right: Math.max(...[...link.getClientRects()].map((r) => r.right)) } : null,
            rights: [...document.querySelectorAll("button, h1, h2, p, .row .title, .row .meta, .file, .steps > li, .annotation, .prmeta")].filter((el) => shown(el) && !el.closest("pre, table")).map((el) => [el.id || el.className || el.tagName, el.getBoundingClientRect().right]),
            files: [...document.querySelectorAll(".file")].map((f) => ({ text: f.textContent, over: f.scrollWidth > f.clientWidth })),
            tools: Object.fromEntries([...document.querySelectorAll(".tools > [id]")].map((el) => [el.id, box(el)])),
            ask: shown(ask) ? { lines: [...ask.querySelectorAll("p span")].map((el) => { const text = document.createRange(); text.selectNodeContents(el); return { ...box(text), height: el.getBoundingClientRect().height }; }), yes: box(document.getElementById("ask-yes")), no: box(document.getElementById("ask-no")) } : null }, "*");
    }, 300));`;
    const frames = Object.entries(VIEWS).map(([id, view]) => {
        const press = PRESS[id] ? `document.getElementById(${JSON.stringify(PRESS[id])}).click();` : "";
        const api = `window.acquireDrawdyApi = () => ({ postMessage() {}, onMessage(f) { setTimeout(() => { f({ type: "view", view: ${JSON.stringify(view).replace(/</g, "\\u003c")} }); ${press} }); return () => {}; } });`;
        // Measured as it settles, not mid-way through a pop-in or a slide.
        const settled = "<style>* { animation: none !important; }</style>";
        const html = PAGE.replace('<script type="module">', `${settled}<script>${api}${probe(id)}</script><script type="module">`);
        return `<iframe srcdoc="${attr(html)}" style="width:${PANEL.width}px;height:${PANEL.height}px;border:0"></iframe>`;
    });
    return inChrome(`<!doctype html><meta charset="utf-8"><body><pre id="out"></pre>${frames.join("")}<script>
        const got = {};
        addEventListener("message", (e) => { got[e.data.id] = e.data; document.getElementById("out").textContent = JSON.stringify(got); });
    </script></body>`);
};

/** Loads `page` in Chrome headless and gives what its frames posted, as the page wrote it into its `#out`. */
const inChrome = <T>(page: string): Record<string, T> => {
    // A file, not a data: URL: every frame carries the whole panel, past what one command-line argument may hold.
    const dir = mkdtempSync(join(tmpdir(), "pr-blackboard-chrome-"));
    const file = join(dir, "page.html");
    writeFileSync(file, page);
    const run = spawnSync(CHROME, ["--headless=new", "--disable-gpu", "--window-size=800,600", "--virtual-time-budget=8000", "--dump-dom", pathToFileURL(file).href], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 60_000,
    });
    rmSync(dir, { recursive: true, force: true });
    const out = /<pre id="out">([^<]*)<\/pre>/.exec(run.stdout ?? "")?.[1] ?? "{}";
    return JSON.parse(out.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
};

(existsSync(CHROME) ? describe : describe.skip)("the panel in Chrome, 320 wide", () => {
    const got = loaded(measure, 60_000);

    it("keeps every view inside the panel, whatever its names, paths and titles hold", () => {
        const views = Object.entries(got());
        expect(views.map(([id, m]) => [id, m.width, m.rights.length > 3, m.rights.filter(([, right]) => right > PANEL.width)])).toEqual(views.map(([id]) => [id, PANEL.width, true, []]));
        expect(Object.keys(got()).sort()).toEqual(Object.keys(VIEWS).sort());
    });

    it("scrolls the description's code block and table sideways, and wraps its URL", () => {
        const m = got().description;
        expect([m.codeScrolls, m.tableScrolls]).toEqual([true, true]);
        expect(m.link?.lines).toBeGreaterThan(1);
    });

    it("cuts long paths at the start a folder at a time, the file's name whole", () => {
        const m = got().loading;
        expect(m.files.map((f) => f.over)).toEqual([false, false, false, false, false]);
        const [cut, plugin, long, short, root] = m.files.map((f) => f.text);
        expect(cut).toMatch(/^…\/(?:[a-z]+\/)?components\/App\.selectionTool\.ts$/);
        expect(plugin).toMatch(/^…\/(?:[a-z-]+\/)?plugin\.ts$/);
        expect(long).toMatch(/^…[a-z_]+types_module\.rs$/);
        expect([short, root]).toEqual(["src/a.ts", "README.md"]);
    });

    it("fits the toolbar at 28 / 33: Overview, Description, then the stepper at the right edge", () => {
        const { tools } = got().description;
        expect(["previous", "next"].map((id) => tools[id].width)).toEqual([30, 30]);
        expect([tools.next.right, tools.position.left - tools.previous.right, tools.next.left - tools.position.right]).toEqual([308, 4, 4]);
        expect(tools.previous.left - tools.description.right).toBeGreaterThanOrEqual(16);
    });

    it.each(["clear confirm", "rebuild confirm"])("sets the %s's question in two lines beside ✓ and ✗, at its widest", (id) => {
        const { lines, yes, no } = present(got()[id].ask, `${id}'s question`);
        expect(lines.map((line) => line.height)).toEqual([16, 16]);
        expect(lines.filter((line) => line.right > yes.left - 4)).toEqual([]);
        expect([yes.width, no.width, no.left - yes.right, no.right]).toEqual([28, 28, 4, 312]);
    });

    it("asks nothing until a control is pressed", () => {
        expect(got().description.ask).toBeNull();
    });
});

const LONG_BODY = Array.from({ length: 80 }, (_, i) => `<p>Paragraph ${i}</p>`).join("");
const READING: ReadingView = { ...base, card: { kind: "pr", description: LONG_BODY } };
const OFFLINE_REBUILD: ReadingView = { ...READING, error: { text: "Couldn't rebuild. Can't reach GitHub. Check your connection and try again.", on: "action", fix: "rebuild", offline: true } };
const MANY: RepoRow[] = Array.from({ length: 60 }, (_, i) => ({ owner: "acme", name: `r${i}`, private: false, open: 1 }));
const START: StartView = { phase: "start", error: null, access: base.access, requests: null, repos: { status: "ready", notice: null, rows: MANY, total: 60, more: null } };
const LIST_RATE: StartView = { ...START, error: { text: "GitHub rate limit reached. Your token has used its 5,000 GitHub requests for this hour. Try again in 12 minutes.", on: "list" } };
const IN_REPO: RepoView = { phase: "repo", error: null, access: base.access, repo: { owner: "acme", name: "r50", private: false, prs: { status: "loading" } } };

/**
 * Each sequence: a script run in a panel frame of its own, the frame focused while it runs, with `send(view)` to send
 * the panel a view, `wait(ms)`, `tip(id)`, the opacity of that control's tooltip, and `done(result)` at its end.
 */
const SEQUENCES: Record<string, string> = {
    dismiss: `send(${JSON.stringify(OFFLINE_REBUILD)}); await wait(50);
        document.querySelector(".rbody").scrollTop = 400; await wait(20);
        document.querySelector(".strip [data-act=dismiss]").click(); await wait(50);
        done({ scrollTop: document.querySelector(".rbody").scrollTop });`,
    cancel: `send(${JSON.stringify(READING)}); await wait(50);
        document.getElementById("clear").click(); await wait(20);
        document.querySelector(".rbody").scrollTop = 400; await wait(20);
        document.getElementById("ask-no").click(); await wait(50);
        done({ scrollTop: document.querySelector(".rbody").scrollTop, focused: document.activeElement.id });`,
    back: `send(${JSON.stringify(START)}); await wait(50);
        document.querySelector('[data-rove="repo:acme/r50"]').click(); send(${JSON.stringify(IN_REPO)}); await wait(50);
        send(${JSON.stringify(START)}); await wait(50);
        const row = document.activeElement.getBoundingClientRect(), list = document.activeElement.closest(".scroll").getBoundingClientRect();
        done({ focused: document.activeElement.dataset.rove, inView: row.top >= list.top && row.bottom <= list.bottom });`,
    retry: `send(${JSON.stringify(LIST_RATE)}); await wait(50);
        const button = document.querySelector(".list-err .text-btn"); button.focus();
        const box = button.getBoundingClientRect(), x = box.left + box.width / 2, mid = box.top + box.height / 2, style = getComputedStyle(button);
        const words = document.createRange(); words.selectNodeContents(button.parentElement.firstChild);
        const above = Math.max(...[...words.getClientRects()].filter((r) => (r.top + r.bottom) / 2 < mid - 8).map((r) => r.bottom));
        done({ ring: button.matches(":focus-visible") && Number.isFinite(above) && box.top - parseFloat(style.outlineOffset) - parseFloat(style.outlineWidth) >= above,
            line: Math.abs(box.height - parseFloat(getComputedStyle(button.parentElement).lineHeight)) <= 1,
            target: [mid - 11.5, mid + 11.5].map((y) => document.elementFromPoint(x, y) === button) });`,
    tooltip: `send(${JSON.stringify(loadingOf(READING, { loading: [], warnings: [] }))}); await wait(20); send(${JSON.stringify(READING)}); await wait(50);
        const placed = tip("next");
        document.getElementById("overview").focus(); document.getElementById("next").focus();
        const own = tip("next");
        document.getElementById("next").click();
        done({ focused: document.activeElement.id, placed, own, pressed: tip("next") });`,
};

/** Runs each sequence in turn, its frame focused, so focus and `:focus-visible` behave as in the panel Drawdy shows. */
const sequences = () => {
    const attr = (text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
    const frames = Object.entries(SEQUENCES).map(([id, body]) => {
        const api = `let listener; window.acquireDrawdyApi = () => ({ postMessage() {}, onMessage(f) { listener = f; return () => {}; } });
            const send = (view) => listener({ type: "view", view }); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            const tip = (id) => getComputedStyle(document.getElementById(id), "::after").opacity;
            const done = (result) => parent.postMessage({ id: ${JSON.stringify(id)}, ...result }, "*");
            addEventListener("message", async (e) => { if (e.data === "go") try { ${body} } catch (err) { done({ error: String(err) }); } });`.replace(/<\//g, "<\\/");
        const settled = "<style>*, *::after { animation: none !important; transition: none !important; }</style>";
        const html = PAGE.replace('<script type="module">', `${settled}<script>${api}</script><script type="module">`);
        return `<iframe id="${id}" srcdoc="${attr(html)}" style="width:${PANEL.width}px;height:${PANEL.height}px;border:0"></iframe>`;
    });
    return inChrome<Record<string, unknown>>(`<!doctype html><meta charset="utf-8"><body><pre id="out"></pre>${frames.join("")}<script>
        const got = {};
        const frames = [...document.querySelectorAll("iframe")];
        const finished = (id) => new Promise((resolve) => addEventListener("message", function on(e) { if (e.data.id !== id) return; removeEventListener("message", on); resolve(e.data); }));
        addEventListener("load", async () => {
            for (const frame of frames) {
                const result = finished(frame.id);
                frame.contentWindow.focus();
                frame.contentWindow.postMessage("go", "*");
                got[frame.id] = await result;
                document.getElementById("out").textContent = JSON.stringify(got);
            }
        });
    </script></body>`);
};

(existsSync(CHROME) ? describe : describe.skip)("the panel in Chrome, through a change", () => {
    const got = loaded(sequences, 60_000);

    it("keeps the reading view's body where it was scrolled as the strip goes: dismissed, or a confirm cancelled", () => {
        expect([got().dismiss, got().cancel]).toEqual([
            { id: "dismiss", scrollTop: 400 },
            { id: "cancel", scrollTop: 400, focused: "clear" },
        ]);
    });

    it("scrolls the row a screen came back to into view as it takes focus", () => {
        expect(got().back).toEqual({ id: "back", focused: "repo:acme/r50", inView: true });
    });

    it("keeps a list line's Try again to its line of words, its ring clear of the line above, and takes clicks 24 px tall", () => {
        expect(got().retry).toEqual({ id: "retry", ring: true, line: true, target: [true, true] });
    });

    it("shows a tooltip only on the reader's own focus: not on Next as it arrives, nor once Next is pressed", () => {
        expect(got().tooltip).toEqual({ id: "tooltip", focused: "next", placed: "0", own: "1", pressed: "0" });
    });
});
