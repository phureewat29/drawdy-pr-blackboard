/**
 * @jest-environment jsdom
 */
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { STRING_COLOURS, STRING_TEXT } from "../lib/board/palette.ts";
import { segments } from "../lib/render/segments.ts";
import type { AccessView, Annotation, CodeCard, Example, LoadingView, LoadStage, PanelView, PrList, PrRow, ReadingView, RepoList, RepoRow, RepoView, StartView, TokenView, WebviewToDriver } from "../shared/protocol.ts";
import { STYLING } from "../test/styling.ts";
import { fresh } from "../test/suite.ts";
import { attempt, invariant } from "../vendor/es-toolkit.ts";
import { arrive } from "./arrive.ts";
import { svg } from "./dom.ts";
import { createPanel } from "./panel.ts";
import { themeCss, webviewHtml } from "./page.ts";
import { PANEL_SCRIPT } from "./script.ts";
import { INITIAL_UI } from "./ui.ts";

const ROOT = join(__dirname, "../..");
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const access = (more: Partial<AccessView> = {}): AccessView => ({ state: "none", login: null, busy: null, error: null, ...more });
const SAVED = access({ state: "saved", login: "mira" });
const REFUSED = access({ state: "refused", login: "mira" });
const failure = (title: string, detail: string, fix?: Annotation["fix"]): Annotation => ({ title, detail, ...(fix ? { fix } : {}) });
// The driver's words, as a view carries them: words.test.ts pins them, so the suites here only pass them through.
const OFFLINE = "Can't reach GitHub. Check your connection and try again.";
const UNREACHABLE: Annotation = { ...failure("Can't reach GitHub", "Check your connection and try again."), offline: true };
const REBUILD_OFFLINE = `Couldn't rebuild. ${OFFLINE}`;
// The panel's own words, added to a failure that Drawdy's permission fixes.
const TURN_ON = "Turn it on in Extensions › PR Blackboard › Manage permissions.";
const markIs = (el: Element | null | undefined, name: Parameters<typeof svg>[0]) => el?.querySelector("svg")?.innerHTML === svg(name, 16).innerHTML;
const warning = (title: string, detail = ""): Annotation => ({ title, detail });

const base: StartView = { phase: "start", error: null, access: access(), requests: null, repos: null };

const repo = (owner: string, name: string, isPrivate: boolean, open: number | null): RepoRow => ({ owner, name, private: isPrivate, open });
const REPOS = [repo("acme", "billing", true, 4), repo("acme", "web", true, 12), repo("acme", "docs", false, 0), repo("acme", "status-page", false, 1)];
const ready = (rows: RepoRow[], more: Partial<{ total: number; more: "idle" | "loading" | null; notice: Annotation | null }> = {}) => ({ status: "ready" as const, rows, total: rows.length, more: null, notice: null, ...more });
const start = (more: Partial<StartView> = {}): StartView => ({ ...base, access: SAVED, requests: { left: 4982, limit: 5000, low: false, ofToken: true, resets: null }, repos: ready(REPOS), ...more });

const pr = (number: number, title: string, author: string, state: PrRow["state"], when: string): PrRow => ({ number, title: segments(title), author, state, when });
const OPEN = [pr(482, "Move the billing webhook onto `queue`", "mira", "open", "opened 2 days ago"), pr(479, "Retry failed invoices with backoff", "mira", "draft", "opened 4 days ago")];
const CLOSED = [pr(478, "Cache the plan list", "ana", "merged", "merged yesterday"), pr(476, "Add `GET /invoices/:id/pdf`", "jonas", "merged", "merged 3 days ago"), pr(475, "Try a usage cap", "mira", "closed", "closed Nov 30")];
const inRepo = (prs: PrList, more: Partial<RepoView> = {}): RepoView => ({ phase: "repo", error: null, access: SAVED, repo: { owner: "acme", name: "billing", private: true, prs }, ...more });
const BILLING_PRS = { status: "ready" as const, open: { rows: OPEN, total: 2, more: null }, closed: { rows: CLOSED, total: 128, more: "idle" as const } };

const BILLING = { title: segments("Move the billing webhook onto `queue`"), state: "open" as const, additions: 1214, deletions: 96, author: "mira", files: 7 };
const step = (key: string, label: string, state: LoadStage["state"], more: Partial<LoadStage> = {}): LoadStage => ({ key, label, state, ...more });
const loading = (more: Partial<LoadingView> = {}): LoadingView => ({
    phase: "loading",
    error: null,
    shortRef: "acme/billing#482",
    pr: null,
    private: true,
    warnings: [],
    access: SAVED,
    parent: { to: "repo", owner: "acme", name: "billing" },
    loading: [step("pr", "Reading the PR", "done", { meta: "0.6 s" }), step("files", "Reading 7 changed files", "active", { meta: "3 / 7" }), step("pin", "Pinning the cards", "todo")],
    failure: null,
    ...more,
});
const failedOpen = (annotation: Annotation, acc = SAVED) =>
    loading({ access: acc, loading: [step("pr", "Reading the PR", "failed"), step("files", "Reading the changed files", "todo")], failure: annotation });

const CARD: CodeCard = {
    kind: "code",
    pin: "c1",
    name: "publishInvoiceEvent",
    status: "NEW",
    where: "src/billing/webhook.ts · 41–88",
    links: [
        { word: "called by", chips: [{ link: "a", name: "handleStripeWebhook", colour: 0 }] },
        { word: "calls", chips: [{ link: "b", name: "queue.publish", colour: 1 }, { link: "c", name: "toInvoiceEvent", colour: null }] },
    ],
};
const reading = (more: Partial<ReadingView> = {}): ReadingView => ({
    phase: "reading",
    error: null,
    shortRef: "acme/billing#482",
    pr: BILLING,
    private: true,
    warnings: [],
    access: SAVED,
    parent: { to: "repo", owner: "acme", name: "billing" },
    total: 9,
    cards: 11,
    current: 4,
    hasPrevious: true,
    hasNext: true,
    card: CARD,
    rebuildCost: null,
    rebuilding: null,
    ...more,
});
const token = (acc: AccessView, more: Partial<TokenView> = {}): TokenView => ({ phase: "token", error: null, access: acc, requests: null, resume: null, repositories: null, ...more });

const example = (shortRef: string, title: string, colour: string): Example => ({ url: `https://github.com/${shortRef.replace("#", "/pull/")}`, shortRef, title: segments(title), colour });
const EXAMPLES = [example("acme/billing#482", "Retry failed invoices with backoff", "#3A6AFF"), example("acme/web#1207", "Move the header onto `grid`", "#BD34FE"), example("northwind/checkout#88", "Cache the plan list", "#41A0A1")];

const $ = (id: string): HTMLElement => {
    const el = document.getElementById(id);
    invariant(el, `#${id} shows`);
    return el;
};
const shown = (id: string) => document.getElementById(id);
const $of = <T extends HTMLElement>(id: string, kind: new () => T): T => {
    const el = $(id);
    invariant(el instanceof kind, `#${id} is a ${kind.name}`);
    return el;
};
const one = (selector: string): HTMLElement => {
    const el = document.querySelector<HTMLElement>(selector);
    invariant(el, `${selector} shows`);
    return el;
};
const active = (): HTMLElement => {
    const el = document.activeElement;
    invariant(el instanceof HTMLElement, "an element has focus");
    return el;
};
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const INLINE = new Set(["B", "CODE", "WBR", "BDI"]);
/** An element's text as read: its elements apart, but inline ones and unbreakable runs. */
const words = (el: Element | null): string => {
    const text = (node: Node): string =>
        node.nodeType === Node.TEXT_NODE
            ? (node.textContent ?? "")
            : [...node.childNodes].map((child) => (child instanceof Element && !INLINE.has(child.nodeName) && !child.classList.contains("nowrap") ? ` ${text(child)} ` : text(child))).join("");
    return el ? text(el).replace(/\s+/g, " ").replace(/ ([,.?:])/g, "$1").trim() : "";
};
const sent = () => panel().post.mock.calls.map(([m]) => m);
const focused = () => (document.activeElement instanceof HTMLElement ? document.activeElement.id || document.activeElement.dataset.rove : undefined);
const type = (text: string) => {
    const field = $of("field", HTMLInputElement);
    field.focus();
    field.value = text;
    field.dispatchEvent(new Event("input", { bubbles: true }));
};
const press = (key: string, on: Element = document.activeElement ?? document.body) => on.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
const paste = async (id: string, text: string) => {
    const input = $of(id, HTMLInputElement);
    input.value = text;
    input.dispatchEvent(new Event("paste", { bubbles: true }));
    await tick();
};
const rows = () => all("[data-rove]");
const lastRow = () => {
    const row = rows().at(-1);
    invariant(row, "a row shows");
    return row;
};
const status = async () => {
    await tick();
    return $("status").textContent;
};

/** The panel, mounted anew for each test, and what it sends the driver. */
const panel = fresh(() => {
    document.body.innerHTML = '<div id="panel"></div>';
    const post = jest.fn<(message: WebviewToDriver) => void>();
    return { post, show: createPanel($("panel"), post, EXAMPLES).show };
});
const show = (view: PanelView) => panel().show(view);

/** The script generator: kept out of the repository, so where it's missing the check is skipped, not passed. */
const GENERATOR = join(ROOT, "scripts/worker.ts");

describe("the panel's script", () => {
    (existsSync(GENERATOR) ? it : it.skip)("is current with its sources", () => {
        const run = spawnSync(process.execPath, [GENERATOR, "--check", "panel"], { cwd: ROOT, encoding: "utf8" });
        expect(run.stdout.trim()).toBe("src/webview/script.ts is current");
    });

    it("runs on its own in the page: it reports ready, follows the theme, and draws the views it is sent", () => {
        const html = webviewHtml(STYLING.light, EXAMPLES);
        document.documentElement.innerHTML = html.replace(/^<!doctype html>\s*<html>|<\/html>$/g, "").replace(/<script type="module">[\s\S]*<\/script>/, "");
        const posted: unknown[] = [];
        const listeners: ((message: unknown) => void)[] = [];
        const listener = (message: unknown) => listeners.forEach((f) => f(message));
        Object.assign(window, { acquireDrawdyApi: () => ({ postMessage: (m: unknown) => posted.push(m), onMessage: (f: (message: unknown) => void) => (listeners.push(f), () => undefined) }) });
        const script = /<script type="module">([\s\S]*)<\/script>/.exec(html)?.[1];
        invariant(script, "the page inlines its script");
        new Function(script)();
        listener({ type: "theme", css: "--dd-accent: lime;" });
        listener({ type: "view", view: base });
        expect([posted, $("theme").textContent, rows().length, html.includes(PANEL_SCRIPT.slice(0, 200))]).toEqual([[{ type: "ready" }], ":root{--dd-accent: lime;}", EXAMPLES.length, true]);
    });
});

describe("the panel's theme", () => {
    const varsOf = (css: string) => new Map([...css.matchAll(/(--[\w-]+): ([^;]+);/g)].map(([, name, value]) => [name, value]));

    it("takes Drawdy's theme and its tokens, and the cards' colours in that theme", () => {
        const css = themeCss(STYLING.dark);
        const vars = varsOf(css);
        expect([css.startsWith("color-scheme: dark;"), vars.get("--dd-surface-panel")]).toEqual([true, STYLING.dark.tokens?.["--dd-surface-panel"]]);
        expect(["--add", "--del", "--md-link", "--k"].every((name) => vars.has(name))).toBe(true);
    });

    it.each(["light", "dark"] as const)("names each string colour as panel text in the %s theme, in the strings' order, so a link's name takes its string's colour", (theme) => {
        const vars = varsOf(themeCss(STYLING[theme]));
        expect(STRING_COLOURS.map((_, i) => vars.get(`--string-${i}`))).toEqual(STRING_TEXT[theme]);
        expect(vars.has(`--string-${STRING_COLOURS.length}`)).toBe(false);
    });
});

describe("start", () => {
    it("without a token, opens a link pasted or typed, or an example, and offers a token at its foot", async () => {
        show(base);
        const field = $of("field", HTMLInputElement);
        expect([field.placeholder, field.getAttribute("aria-label"), words($("list-label"))]).toEqual(["Paste a GitHub PR link", "GitHub PR link", "Examples"]);
        expect(rows().map((r) => words(r.querySelector(".meta")))).toEqual(EXAMPLES.map((s) => s.shortRef));
        expect($("access").getAttribute("aria-label")).toBe("Add a GitHub token. For your repositories and private PRs.");
        rows()[1].click();
        await paste("field", "acme/web/1207");
        type("github.com/acme/web/pull/1207");
        press("Enter");
        expect(sent()).toEqual([
            { type: "open", url: EXAMPLES[1].url },
            { type: "open", url: "acme/web/1207" },
            { type: "open", url: "github.com/acme/web/pull/1207" },
        ]);
    });

    it("with a token, lists its repositories by owner, each with its open PRs in a column, and the token's requests at its foot", () => {
        show(start());
        expect([$of("field", HTMLInputElement).placeholder, $("field").getAttribute("aria-label")]).toEqual(["Paste a PR link or find a repository", "PR link or repository"]);
        expect(words($("list-label"))).toBe("Repositories in acme 4 Open PRs");
        expect(rows().map((r) => r.getAttribute("aria-label"))).toEqual(["billing, private, 4 open PRs", "web, private, 12 open PRs", "docs, public, no open PRs", "status-page, public, 1 open PR"]);
        expect(all(".count").map((c) => [c.textContent, c.dataset.tip])).toEqual([
            ["4", "4 open PRs"],
            ["12", "12 open PRs"],
            ["1", "1 open PR"],
        ]);
        expect(words($("access"))).toBe("GitHub token: @mira 4,982 of 5,000 requests left");
        show(start({ repos: ready([repo("mira", "dotfiles", false, 0), repo("mira", "notes", true, 2)]) }));
        expect(words($("list-label"))).toBe("Your repositories 2 Open PRs");
        show(start({ repos: ready([repo("acme", "billing", true, 4), repo("northwind", "checkout", true, 7)]) }));
        expect([words($("list-label")), rows()[1].querySelector(".title")?.textContent]).toEqual(["Repositories 2 Open PRs", "northwind/checkout"]);
        rows()[1].click();
        expect(sent()).toEqual([{ type: "repo", owner: "northwind", name: "checkout" }]);
    });

    it("filters its repositories as the reader types, Enter opening the first; with more pages, counts what's loaded and offers the next", () => {
        show(start({ repos: ready(REPOS, { total: 214, more: "idle" }) }));
        type("BIL");
        expect([words($("list-label")), rows().map((r) => r.dataset.rove), all("[data-enter] .kbd").length]).toEqual(["Repositories in acme 1 of 4 loaded Open PRs", ["repo:acme/billing", "more:repos"], 1]);
        press("Enter");
        type("payments");
        expect(words(document.querySelector(".nomatch"))).toBe("No repository matches payments. Paste a PR link to open any PR.");
        $("field").focus();
        press("ArrowDown");
        expect(active().getAttribute("aria-label")).toBe("Show more repositories");
        active().click();
        show(start({ repos: ready(REPOS, { total: 214, more: "loading" }) }));
        expect([words(rows()[0]), rows()[0].getAttribute("aria-busy")]).toEqual(["Loading…", "true"]);
        rows()[0].click();
        expect(sent()).toEqual([
            { type: "repo", owner: "acme", name: "billing" },
            { type: "more", list: "repos" },
        ]);
    });

    it("turns what was typed into the row it opens: a PR link opens on paste, a repository on Enter", async () => {
        show(start());
        type("https://github.com/acme/web/pull/1207/files");
        expect([words($("list-label")), words(rows()[0])]).toEqual(["PR link", "Open acme/web#1207"]);
        type("github.com/acme/billing.git");
        expect([words($("list-label")), words(rows()[0])]).toEqual(["Repository", "Open acme/billing"]);
        press("Enter");
        await paste("field", "github.com/acme/web/pull/1207");
        await paste("field", "acme");
        expect(sent()).toEqual([
            { type: "repo", owner: "acme", name: "billing" },
            { type: "open", url: "github.com/acme/web/pull/1207" },
        ]);
    });

    it("opens a link to any page of a listed repository by its name on GitHub, whatever case was typed", () => {
        show(start({ repos: ready([repo("NorthwindHQ", "ledger", true, 6), ...REPOS]) }));
        type("https://github.com/NORTHWINDHQ/Ledger/pulls?q=is%3Aopen");
        expect([words($("list-label")), words(rows()[0])]).toEqual(["Repository", "Open NorthwindHQ/ledger"]);
        press("Enter");
        // One the list doesn't hold opens as typed: GitHub reads names in any case.
        type("git@github.com:other-org/Tools.git");
        expect(words(rows()[0])).toBe("Open other-org/Tools");
        press("Enter");
        expect(sent()).toEqual([
            { type: "repo", owner: "NorthwindHQ", name: "ledger" },
            { type: "repo", owner: "other-org", name: "Tools" },
        ]);
    });

    it("shows a list's state in its place: loading, out of reach, no repositories, or counts the token can't read", () => {
        show(start({ repos: { status: "loading" } }));
        expect([words($("list-label")), document.querySelector("[aria-busy=true]")?.querySelectorAll(".sk-row").length]).toEqual(["Repositories Open PRs", 9]);
        show(start({ repos: { status: "failed", failure: UNREACHABLE } }));
        expect([words(document.querySelector(".empty")), all(".empty .btn").map((b) => [b.textContent, b.classList.contains("primary")])]).toEqual([`${UNREACHABLE.title} ${UNREACHABLE.detail} Try again`, [["Try again", true]]]);
        // The crossed-out Wi-Fi comes from `offline`, never from the words.
        expect([markIs(document.querySelector(".empty .tile"), "wifi-off"), markIs(document.querySelector(".empty .tile"), "circle-x")]).toEqual([true, false]);
        show(start({ repos: { status: "failed", failure: failure(UNREACHABLE.title, UNREACHABLE.detail) } }));
        expect(markIs(document.querySelector(".empty .tile"), "circle-x")).toBe(true);
        all(".empty .btn")[0].click();
        show(start({ repos: ready([]) }));
        expect(words(document.querySelector(".empty"))).toBe(
            "No repositories Your token can't see any repositories yet. On GitHub, add the ones you review to it, or wait for the organization to approve it: github.com/settings/personal-access-tokens Check again"
        );
        const notice = failure("Token can't read PRs", "On GitHub, set your token's Pull requests permission to Read-only, then try again.", "retry-or-token");
        show(start({ repos: ready(REPOS.map((r) => ({ ...r, open: null })), { notice }) }));
        expect([words(document.querySelector(".notice")), words($("list-label")), all(".count").length, rows()[0].getAttribute("aria-label")]).toEqual([
            `${notice.title} ${notice.detail} Try again Edit token`,
            "Repositories in acme 4",
            0,
            "billing, private",
        ]);
        expect(sent()).toEqual([{ type: "reload" }]);
    });

    it("puts a held token's fix in the list's place, the field opening links, and says it at the foot", () => {
        const held: [AccessView, string, string, string][] = [
            [REFUSED, "GitHub refused your token It may have expired or been revoked. Replace it to see your repositories. Public PRs still open from a link. Replace token", "Refused by GitHub", "token"],
            [access({ state: "signed-out", login: "mira" }), "Sign in to Drawdy Your GitHub token is kept in your Drawdy account. Sign in to see your repositories. Check again", "Signed out of Drawdy", "reload"],
            [
                access({ state: "denied", login: "mira" }),
                `Turn on Drawdy's key store Your GitHub token is kept there, and it's off for PR Blackboard. ${TURN_ON} Check again`,
                "Drawdy's key store is off",
                "reload",
            ],
        ];
        const seen = ([acc]: (typeof held)[number]) => {
            show(start({ access: acc }));
            return [words(document.querySelector(".empty")), $of("field", HTMLInputElement).placeholder, words($("access").querySelector(".n")), one(".empty .btn").getAttribute("data-act")];
        };
        expect(held.map(seen)).toEqual(held.map(([, state, note, act]) => [state, "Paste a GitHub PR link", note, act]));
        expect(all(".empty .nowrap").map((s) => s.textContent)).toEqual(["Extensions", "PR Blackboard", "Manage permissions"]);
        show({ ...base, access: access({ state: "signed-out" }) });
        expect([words($("list-label")), words($("access"))]).toEqual(["Examples", "Add a GitHub token Sign in to Drawdy first"]);
    });

    it("warns at its foot when the driver says few requests are left this hour, whatever the count", () => {
        show(start({ requests: { left: 6, limit: 5000, low: true, ofToken: true, resets: "3:40 PM" } }));
        expect([words($("access").querySelector(".n")), $("access").querySelector(".tile")?.classList.contains("warn")]).toEqual(["6 of 5,000 requests left. Resets at 3:40 PM.", true]);
        show({ ...base, requests: { left: 6, limit: 60, low: true, ofToken: false, resets: "3:40 PM" } });
        expect(words($("access").querySelector(".n"))).toBe("6 of 60 requests left. A token allows 5,000.");
        show(start({ requests: { left: 6, limit: 5000, low: false, ofToken: true, resets: null } }));
        expect($("access").querySelector(".tile")?.classList.contains("warn")).toBe(false);
    });

    it("rings the field red with the driver's words under it, until the reader types", () => {
        show(base);
        type("acme/web/1207");
        const error = { text: "Only GitHub PR links work, like github.com/owner/repo/pull/123.", on: "field" as const };
        show({ ...base, error });
        expect([$("field").getAttribute("aria-invalid"), words($("field-error")), $("field-error").getAttribute("role"), $of("field", HTMLInputElement).value]).toEqual(["true", error.text, "alert", "acme/web/1207"]);
        type("acme/web/12");
        expect([shown("field-error"), $("field").getAttribute("aria-invalid")]).toEqual([null, null]);
    });

    it("says why a list's read again or next page failed in a line under its label, the rows kept and the field left alone; Show more tries again", () => {
        show(start({ repos: ready(REPOS, { total: 214, more: "idle" }), error: { text: OFFLINE, on: "list", offline: true } }));
        const line = document.querySelector(".list-err");
        expect([words(line), line?.getAttribute("role"), line?.previousElementSibling?.id, markIs(line, "wifi-off")]).toEqual([`${OFFLINE} Try again`, "alert", "list-label", true]);
        expect([$("field").getAttribute("aria-invalid"), $("field").closest(".field")?.classList.contains("invalid"), shown("field-error")]).toEqual([null, false, null]);
        expect(rows().map((r) => r.dataset.rove)).toEqual([...REPOS.map((r) => `repo:${r.owner}/${r.name}`), "more:repos"]);
        // Typing filters the rows; the line stays until the driver's next view.
        type("bil");
        expect(words(document.querySelector(".list-err"))).toBe(`${OFFLINE} Try again`);
        lastRow().click();
        one(".list-err [data-act=reload]").click();
        expect(sent()).toEqual([{ type: "more", list: "repos" }, { type: "reload" }]);
        // An action's error over the list has no Try again: what failed was no list.
        const error = { text: "Couldn't open acme/billing#482.", on: "action" as const };
        show(start({ error }));
        expect(words(document.querySelector(".list-err"))).toBe(error.text);
    });

    it.each<[string, RepoList]>([
        ["loading", { status: "loading" }],
        ["out of reach", { status: "failed", failure: UNREACHABLE }],
        ["empty", ready([])],
    ])("opens a typed PR link on Enter whatever state the list is in: %s", (_, repos) => {
        show(start({ repos }));
        type("github.com/acme/web/pull/1207");
        expect([words($("list-label")), words(rows()[0])]).toEqual(["PR link", "Open acme/web#1207"]);
        press("Enter");
        expect(sent()).toEqual([{ type: "open", url: "acme/web#1207" }]);
    });
});

describe("a command Drawdy refused", () => {
    const error = { text: "Permission needed. PR Blackboard can't read this board without it.", on: "notice" as const, fix: "permission" as const };

    it.each([
        ["start", start({ error })],
        ["repository", inRepo(BILLING_PRS, { error })],
    ])("shows on the %s view as an amber notice under the field, naming the menu path whole, the rows kept", (_, view) => {
        show(view);
        const shownNotice = one(".notice.warn");
        expect([
            words(shownNotice),
            shownNotice.querySelector(":scope > .warn-mark") !== null,
            all(".notice.warn .nowrap").map(words),
            shownNotice.querySelector(".btn"),
            rows().length > 0,
            $("field").getAttribute("aria-invalid"),
        ]).toEqual([`${error.text} ${TURN_ON}`, true, ["Extensions", "PR Blackboard", "Manage permissions"], null, true, null]);
    });

    it("sits above the list's label, as it isn't about the list; a list's red line goes, nothing of it left", () => {
        show(start({ error: { text: OFFLINE, on: "list", offline: true } }));
        show(start({ error }));
        expect([document.querySelector(".list-err"), one(".notice.warn").closest(".notice-wrap")?.nextElementSibling?.id]).toEqual([null, "list-label"]);
    });
});

describe("keyboard and focus", () => {
    it("gives each list one Tab stop: ↓ from the field enters it, ↑ and ↓ move, ↑ on the first row goes back", () => {
        show(start());
        expect(focused()).toBe("field");
        expect(rows().map((r) => r.tabIndex)).toEqual([0, -1, -1, -1]);
        press("ArrowDown");
        press("ArrowDown");
        expect([focused(), rows().map((r) => r.tabIndex)]).toEqual(["repo:acme/web", [-1, 0, -1, -1]]);
        press("ArrowUp");
        press("ArrowUp");
        expect(focused()).toBe("field");
    });

    it("closes one layer on Esc: the field's text, then Back", () => {
        show(start());
        type("bil");
        press("Escape");
        expect([$of("field", HTMLInputElement).value, sent()]).toEqual(["", []]);
        show(inRepo(BILLING_PRS));
        type("cache");
        press("Escape");
        press("Escape");
        expect([$of("field", HTMLInputElement).value, sent()]).toEqual(["", [{ type: "back" }]]);
    });

    it("leaves Enter that commits an input method's composition to the input method", () => {
        show(inRepo(BILLING_PRS));
        type("retry");
        $("field").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
        expect(sent()).toEqual([]);
    });

    it("hands focus back to the PR row after a Clear that failed, not to the field", () => {
        show(inRepo(BILLING_PRS));
        rows()[1].click();
        show(reading());
        $("clear").click();
        $("ask-yes").click();
        show(reading({ error: { text: "Couldn't clear the board.", on: "action" } }));
        show(inRepo(BILLING_PRS));
        expect(focused()).toBe("pr:479");
    });

    it("hands focus back to what left a screen when it returns, else to the screen's field", () => {
        show(start());
        rows()[1].click();
        show(inRepo(BILLING_PRS));
        expect(focused()).toBe("field");
        show(start());
        expect([focused(), rows()[1].tabIndex]).toEqual(["repo:acme/web", 0]);
        $("access").click();
        show(token(SAVED));
        show(start());
        expect(focused()).toBe("access");
    });

    it("shows no tooltip on a control the panel focused itself, through every step, until the reader focuses it: Next on arrival, Previous at the last card", () => {
        const placed = (id: string) => $(id).hasAttribute("data-placed");
        show(loading());
        show(reading({ current: 0 }));
        expect([focused(), placed("next"), $("next").getAttribute("data-tip")]).toEqual(["next", true, "Next (→)"]);
        show(reading({ current: 1 }));
        expect([focused(), placed("next")]).toEqual(["next", true]);
        // Tabbing away and back makes it the reader's: its tooltip shows.
        $("overview").focus();
        $("next").focus();
        expect([focused(), placed("next")]).toEqual(["next", false]);
        // Pressed, its tooltip has done its job: it waits until the reader focuses it again.
        $("next").click();
        expect([focused(), placed("next")]).toEqual(["next", true]);
        $("previous").focus();
        show(reading({ current: 8, hasNext: true }));
        $("next").focus();
        show(reading({ current: 9, hasNext: false }));
        expect([focused(), placed("previous"), $("previous").getAttribute("data-tip")]).toEqual(["previous", true, "Previous (←)"]);
    });
});

describe("what stays through a change", () => {
    /** Whether `el` is still on the page, never put back: putting an element back drops its focus and its scroll. */
    const stays = (el: Element | null, act: () => void) => {
        const moves = new MutationObserver(() => undefined);
        moves.observe($("panel"), { childList: true, subtree: true });
        act();
        const removed = moves.takeRecords().flatMap((r) => [...r.removedNodes]);
        moves.disconnect();
        return el !== null && el.isConnected && !removed.some((node) => node.contains(el));
    };

    it("keeps the reading view's body and focus when its strip comes or goes", () => {
        show(reading({ rebuildCost: { files: 640, requests: 8, limit: 5000 } }));
        $("rebuild").click();
        $("ask-yes").click();
        const [body, tools] = [document.querySelector(".rbody"), document.querySelector(".tools")];
        expect(stays(tools, () => show(reading({ rebuilding: "Reading 7 changed files" })))).toBe(true);
        expect(stays(tools, () => show(reading()))).toBe(true);
        expect(focused()).toBe("next");
        show(reading({ error: { text: REBUILD_OFFLINE, on: "action", offline: true } }));
        expect(stays(body, () => one(".strip [data-act=dismiss]").click())).toBe(true);
        $("next").focus();
        $("next").click();
        show(reading({ current: 5 }));
        expect(focused()).toBe("next");
    });

    it("keeps a list, and focus on Show more, when its error line goes as the next page loads", () => {
        show(start({ repos: ready(REPOS, { total: 214, more: "idle" }), error: { text: OFFLINE, on: "list", offline: true } }));
        lastRow().focus();
        expect(stays(document.querySelector(".scroll"), () => show(start({ repos: ready(REPOS, { total: 214, more: "loading" }) })))).toBe(true);
        expect(focused()).toBe("more:repos");
        show(inRepo(BILLING_PRS, { error: { text: OFFLINE, on: "list", offline: true } }));
        lastRow().focus();
        expect(stays(document.querySelector(".scroll"), () => show(inRepo({ ...BILLING_PRS, closed: { ...BILLING_PRS.closed, more: "loading" } })))).toBe(true);
        expect(focused()).toBe("more:closed");
    });

    it("keeps focus where it was when what's around it changes: Save as its error goes, the foot as repositories load", () => {
        show(token(access({ error: { text: "GitHub refused this token." } })));
        $("save-token").focus();
        show(token(access({ busy: "checking" })));
        expect(focused()).toBe("save-token");
        show(start({ repos: { status: "loading" } }));
        $("access").focus();
        show(start());
        expect(focused()).toBe("access");
    });

    it("keeps focus in the list when Show more's row goes with the last page: on the first row it brought", () => {
        show(start({ repos: ready(REPOS, { total: 6, more: "idle" }) }));
        lastRow().focus();
        lastRow().click();
        show(start({ repos: ready(REPOS, { total: 6, more: "loading" }) }));
        show(start({ repos: ready([...REPOS, repo("acme", "api", false, 2), repo("acme", "cli", false, 1)], { total: 6, more: null }) }));
        expect(focused()).toBe("repo:acme/api");
    });
});

describe("repository", () => {
    it("lists open PRs, then closed and merged ones, each group with its count and its own next page", () => {
        show(inRepo(BILLING_PRS));
        expect([$("back").getAttribute("aria-label"), words(document.querySelector("h1"))]).toEqual(["Back to repositories", "Private: acme/billing"]);
        expect([$of("field", HTMLInputElement).placeholder, $("field").getAttribute("aria-label")]).toEqual(["Filter, or type a PR number", "Filter PRs, or type a PR number"]);
        expect(all(".group").map(words)).toEqual(["Open 2", "Closed 128"]);
        expect(all(".row .meta").map(words)).toEqual(["#482 · mira · opened 2 days ago", "#479 · Draft · mira · opened 4 days ago", "#478 · ana · merged yesterday", "#476 · jonas · merged 3 days ago", "#475 · mira · closed Nov 30"]);
        expect(words(rows()[1].querySelector(".title"))).toBe("Draft: Retry failed invoices with backoff");
        rows()[0].click();
        all("[data-act=more]")[0].click();
        expect(all("[data-act=more]").map((b) => b.getAttribute("aria-label"))).toEqual(["Show more closed PRs"]);
        expect(sent()).toEqual([
            { type: "open", url: "acme/billing#482" },
            { type: "more", list: "closed" },
        ]);
    });

    it("filters by number, title or author, counting what's loaded; a number none loaded has opens that PR", () => {
        show(inRepo(BILLING_PRS));
        type("invoice");
        expect([all(".group").map(words), rows().map((r) => r.dataset.rove), document.querySelector("[data-enter]")?.getAttribute("data-rove")]).toEqual([
            ["Open 1 of 2", "Closed 1 of 3 loaded"],
            ["pr:479", "pr:476", "more:closed"],
            "pr:479",
        ]);
        type("#476");
        expect(document.querySelector("[data-enter]")?.getAttribute("data-rove")).toBe("pr:476");
        type("1207");
        expect([words($("list-label")), words(rows()[0])]).toEqual(["PR number", "Open acme/billing#1207"]);
        press("Enter");
        expect(sent()).toEqual([{ type: "open", url: "acme/billing#1207" }]);
    });

    it("reads words with a slash as words, never as a repository: `ci/cd` filters titles", () => {
        show(inRepo({ ...BILLING_PRS, open: { ...BILLING_PRS.open, rows: [pr(482, "ci/cd: cache node_modules", "mira", "open", "opened 2 days ago"), ...OPEN.slice(1)] } }));
        type("ci/cd");
        expect(rows().map((r) => r.dataset.rove)).toEqual(["pr:482", "more:closed"]);
    });

    it.each<[string, PrList]>([
        ["loads", { status: "loading" }],
        ["holds nothing", { status: "ready", open: { rows: [], total: 0, more: null }, closed: { rows: [], total: 0, more: null } }],
    ])("opens a typed number on Enter while its list %s", (_, prs) => {
        show(inRepo(prs));
        type("#12");
        press("Enter");
        expect(sent()).toEqual([{ type: "open", url: "acme/billing#12" }]);
    });

    it("shows its list's state in its place", () => {
        show(inRepo({ status: "loading" }));
        expect(document.querySelectorAll(".sk-row.two")).toHaveLength(6);
        show(inRepo({ status: "ready", open: { rows: [], total: 0, more: null }, closed: { rows: [], total: 0, more: null } }));
        expect(words(document.querySelector(".empty"))).toBe("No PRs yet acme/billing has no open or closed PRs.");
        show(inRepo({ status: "failed", failure: failure("Repository not found", "Check the name. If it's right, add this repository to your token on GitHub, or wait for the organization to approve the token.", "retry-or-token") }));
        expect([words(document.querySelector(".empty h2")), all(".empty .btn").map(words)]).toEqual(["Repository not found", ["Try again", "Edit token"]]);
        show(inRepo({ status: "failed", failure: UNREACHABLE }));
        expect(markIs(document.querySelector(".empty .tile"), "wifi-off")).toBe(true);
        show(inRepo(BILLING_PRS, { error: { text: OFFLINE, on: "list", offline: true } }));
        expect([words(document.querySelector(".list-err")), shown("field-error"), $("field").getAttribute("aria-invalid"), lastRow().getAttribute("aria-label")]).toEqual([`${OFFLINE} Try again`, null, null, "Show more closed PRs"]);
        expect(document.querySelector(".list-err + * .group")).not.toBeNull();
    });
});

describe("loading", () => {
    it("lists the steps as a CI job does, each state said in words, and Back cancels while it runs", () => {
        show(loading({ pr: BILLING }));
        expect([$("back").getAttribute("aria-label"), words(document.querySelector("h1")), words(document.querySelector(".prmeta"))]).toEqual(["Cancel and go back", "Private: acme/billing #482", "Open +1,214 −96 mira · 7 files"]);
        expect(all(".steps > li").map(words)).toEqual(["Reading the PR, done 0.6 s", "Reading 7 changed files, under way 3 / 7", "Pinning the cards, to do"]);
        expect(words(document.querySelector(".notice.quiet"))).toBe("Private repository: anyone who can open this board can read its code.");
        press("Escape");
        $("back").click();
        expect(sent()).toEqual([{ type: "back" }]);
    });

    it("leads a failure with what fixes it, its steps never run gone, and focuses its first action once", () => {
        const cases: [Annotation, AccessView, string[]][] = [
            [UNREACHABLE, access(), ["Try again"]],
            [failure("GitHub rate limit reached", "Add a token for 5,000 an hour.", "token"), access(), ["Add token", "Try again"]],
            [failure("PR not found", "Check the link.", "retry-or-token"), SAVED, ["Try again", "Edit token"]],
            [failure("GitHub refused your token", "Replace it to open this PR.", "token-only"), REFUSED, ["Replace token"]],
        ];
        const seen = ([annotation, acc]: (typeof cases)[number]) => {
            show(loading());
            $("back").focus();
            show(failedOpen(annotation, acc));
            const actions = all(".fail-acts .btn");
            return [actions.map(words), focused() === actions[0].id, all(".steps > li").length, document.querySelector(".notice.quiet")];
        };
        expect(cases.map(seen)).toEqual(cases.map(([, , actions]) => [actions, true, 1, null]));
        expect($("back").getAttribute("aria-label")).toBe("Back to acme/billing");
        $("fix-token").click();
        press("Escape");
        show(failedOpen(failure("PR not found", "Check the link.", "retry-or-token")));
        $("retry").click();
        expect(sent()).toEqual([{ type: "token" }, { type: "back" }, { type: "open", url: "acme/billing#482" }]);
    });

    it("shows its warnings open, and each PR keeps them as the reader left them", () => {
        const notes = [warning("548 files not read", "PR Blackboard reads up to 40 code and 40 test files."), warning("No diff for 3 files")];
        show(loading({ warnings: notes }));
        const summary = () => one(".summary");
        expect([words(summary()), summary().getAttribute("aria-expanded")]).toEqual(["2 warnings", "true"]);
        summary().click();
        show(loading({ warnings: notes, loading: [step("pr", "Reading the PR", "done")] }));
        expect(summary().getAttribute("aria-expanded")).toBe("false");
    });

    it("waits for the open's own failure: a step that failed first keeps the header, the steps to come, the private notice and Esc", () => {
        const parserFailed = [step("pr", "Reading the PR", "done"), step("parser", "Downloading the parser", "failed"), step("files", "Reading 7 changed files", "active"), step("pin", "Pinning the cards", "todo")];
        show(loading());
        $("back").focus();
        show(loading({ loading: parserFailed }));
        press("Escape");
        expect([$("back").getAttribute("aria-label"), all(".steps > li").length, document.querySelector(".notice.quiet") !== null, focused(), sent()]).toEqual(["Cancel and go back", 4, true, "back", []]);
        show(loading({ loading: parserFailed.map((s) => (s.state === "active" ? { ...s, state: "todo" as const } : s)), failure: failure("Download failed", "Couldn't download the TypeScript parser from cdn.jsdelivr.net. Try again.") }));
        expect([$("back").getAttribute("aria-label"), focused()]).toEqual(["Back to acme/billing", "retry"]);
    });

    it("hands focus back to the action the reader left a failed open by, coming back to it from the token view", () => {
        show(loading());
        $("back").focus();
        show(failedOpen(failure("PR not found", "Check the link.", "retry-or-token")));
        expect(focused()).toBe("retry");
        $("fix-token").click();
        show(token(SAVED, { resume: "acme/billing#482" }));
        show(failedOpen(failure("PR not found", "Check the link.", "retry-or-token")));
        expect(focused()).toBe("fix-token");
    });

    it("says why the reader's last action failed on a strip under the header, as the reading view does, until dismissed", () => {
        const text = `Couldn't rebuild acme/web#1. ${OFFLINE}`;
        show(loading({ error: { text, on: "action", offline: true } }));
        expect([words(document.querySelector(".strip.bad")), markIs(document.querySelector(".strip.bad"), "wifi-off")]).toEqual([text, true]);
        one(".strip [data-act=dismiss]").click();
        expect(document.querySelector(".strip")).toBeNull();
    });

    it("asks for Drawdy's permission on a failure it fixes, naming the menu path whole, with Try again", () => {
        show(loading());
        $("back").focus();
        const refused = failure("Permission needed", "PR Blackboard can't read this board without it.", "permission");
        show(failedOpen(refused));
        expect([words(document.querySelector(".failure .ad")), all(".failure .ad .nowrap").map(words), all(".fail-acts .btn").map(words), focused()]).toEqual([
            `${refused.detail} ${TURN_ON}`,
            ["Extensions", "PR Blackboard", "Manage permissions"],
            ["Try again"],
            "retry",
        ]);
    });
});

describe("reading", () => {
    it("heads the board with Back, Rebuild and Clear, the PR's block, the step's card, then the toolbar", () => {
        show(reading());
        expect(["back", "rebuild", "clear", "previous", "next"].map((id) => [$(id).getAttribute("aria-label"), $(id).dataset.tip])).toEqual([
            ["Back to acme/billing", "Back to acme/billing"],
            ["Rebuild", "Rebuild from GitHub"],
            ["Clear board", "Clear this board"],
            ["Previous card", "Previous (←)"],
            ["Next card", "Next (→)"],
        ]);
        expect(focused()).toBe("next");
        expect([words($("name")), words($("path")), all("#links .link").map((b) => [words(b), b.style.color]), words($("position"))]).toEqual([
            "publishInvoiceEvent NEW",
            "src/billing/webhook.ts · 41–88",
            [
                ["handleStripeWebhook", "var(--string-0)"],
                ["queue.publish", "var(--string-1)"],
                ["toInvoiceEvent", ""],
            ],
            "5 / 9",
        ]);
        all("#links .link")[1].click();
        expect(words($("view-file"))).toBe("View file");
        $("view-file").click();
        expect(sent()).toEqual([{ type: "follow", link: "b" }, { type: "view-file" }]);
    });

    it("says the board is ready before a step, its warnings shut, and marks the step at Overview and Description", () => {
        show(reading({ current: null, card: null, total: 33, hasPrevious: false, warnings: [warning("Card limit reached")] }));
        expect([words(document.querySelector(".fresh")), words($("position")), one(".summary").getAttribute("aria-expanded"), $of("previous", HTMLButtonElement).disabled]).toEqual([
            "The board is ready Step through it with Next or →: the overview, the description, then each card. Or click a card on the board to read it here.",
            "– / 33",
            "false",
            true,
        ]);
        show(reading({ current: 1, card: { kind: "pr", description: null } }));
        expect([$("description").getAttribute("aria-current"), $("overview").getAttribute("aria-current"), words($("pr-body"))]).toEqual(["step", null, "No description provided."]);
        show(reading({ current: 0, card: { kind: "pr", description: "<p>Moves the <b>webhook</b>.</p>" } }));
        expect([$("overview").getAttribute("aria-current"), $("pr-body").innerHTML, words(document.querySelector(".notice.quiet"))]).toEqual(["step", "<p>Moves the <b>webhook</b>.</p>", "Private repository: anyone who can open this board can read its code."]);
    });

    it("steps with ← and → outside the scrolling body, and with the toolbar", () => {
        show(reading({ card: { kind: "pr", description: "<p>Text</p>" } }));
        press("ArrowRight");
        press("ArrowLeft", $("pr-body"));
        press("ArrowLeft");
        $("overview").click();
        $("description").click();
        expect(sent()).toEqual([{ type: "next" }, { type: "previous" }, { type: "overview" }, { type: "description" }]);
    });

    it("asks before Clear, focus on ✗; ✗ hands focus back, and only ✓ clears", () => {
        show(reading());
        $("clear").click();
        expect([words(document.querySelector(".ask p")), focused(), $("clear").classList.contains("pressed"), $of("clear", HTMLButtonElement).disabled, sent()]).toEqual([
            "Clear this PR's 11 cards and lines? Your notes stay.",
            "ask-no",
            true,
            true,
            [],
        ]);
        $("ask-no").click();
        expect([document.querySelector(".ask"), focused()]).toEqual([null, "clear"]);
        show(reading({ cards: 1 }));
        $("clear").click();
        expect(words(document.querySelector(".ask p"))).toBe("Clear this PR's card? Your notes stay.");
        press("Escape");
        press("Escape");
        $("clear").click();
        $("ask-yes").click();
        expect([sent(), $of("clear", HTMLButtonElement).disabled]).toEqual([[{ type: "close" }, { type: "clear" }], true]);
        show(start());
        expect(focused()).toBe("field");
    });

    it("rebuilds at once for the usual 2 requests, and asks first past them", () => {
        show(reading());
        $("rebuild").click();
        expect($of("rebuild", HTMLButtonElement).disabled).toBe(true);
        show(reading({ rebuildCost: { files: 640, requests: 8, limit: 5000 } }));
        $("rebuild").click();
        expect([words(document.querySelector(".ask p")), $("ask-yes").getAttribute("aria-label")]).toEqual(["Rebuild reads 640 files. Use 8 of the hour's 5,000 requests?", "Rebuild"]);
        $("ask-yes").click();
        expect(sent()).toEqual([{ type: "rebuild" }, { type: "rebuild" }]);
        show(reading({ rebuilding: "Reading 7 changed files" }));
        expect([words(document.querySelector(".strip")), $of("rebuild", HTMLButtonElement).disabled, $of("clear", HTMLButtonElement).disabled]).toEqual(["Rebuilding · Reading 7 changed files", true, true]);
    });

    it("says why an action failed in the strip, with the token button when the error names the token, until dismissed", () => {
        const refused = { text: "Couldn't rebuild. GitHub refused your token. It may have expired or been revoked.", on: "action" as const, fix: "token" as const };
        show(reading({ access: REFUSED, error: refused }));
        expect([words(document.querySelector(".strip.bad")), markIs(document.querySelector(".strip.bad"), "circle-x")]).toEqual([`${refused.text} Replace token`, true]);
        one(".strip [data-act=token]").click();
        expect(sent()).toEqual([{ type: "token" }]);
        one(".strip [data-act=dismiss]").click();
        expect(document.querySelector(".strip")).toBeNull();
        // The button's words follow the token's state; with no fix named, none shows, whatever the state.
        show(reading({ access: access(), error: { text: "This network has used GitHub's 60 requests for this hour. Try again in 12 minutes, or add a GitHub token for 5,000 an hour.", on: "action", fix: "token" } }));
        expect(all(".strip .acts .btn").map(words)).toEqual(["Add token"]);
        show(reading({ access: REFUSED, error: { text: REBUILD_OFFLINE, on: "action", offline: true } }));
        expect([all(".strip .acts .btn"), markIs(document.querySelector(".strip.bad"), "wifi-off")]).toEqual([[], true]);
    });

    it("offers Try again on the strip for a rebuild that couldn't reach GitHub, asking first as Rebuild does", () => {
        const offline = { text: REBUILD_OFFLINE, on: "action" as const, fix: "rebuild" as const, offline: true as const };
        show(reading());
        $("rebuild").click();
        show(reading({ error: offline }));
        expect(all(".strip .acts .btn").map(words)).toEqual(["Try again"]);
        all(".strip .acts .btn")[0].click();
        show(reading({ error: offline, rebuildCost: { files: 640, requests: 8, limit: 5000 } }));
        all(".strip .acts .btn")[0].click();
        expect([words(document.querySelector(".ask p")), sent()]).toEqual(["Rebuild reads 640 files. Use 8 of the hour's 5,000 requests?", [{ type: "rebuild" }, { type: "rebuild" }]]);
        // Out of reach on anything else, the strip has no Try again: it would rebuild what the reader never asked to.
        show(reading({ error: { text: "Can't reach GitHub. Check your connection and try again.", on: "action", offline: true } }));
        expect(all(".strip .acts .btn")).toEqual([]);
    });

    it("hands focus back to the strip's Try again, lime as every failure's first action, when the question it opened is cancelled", () => {
        const offline = { text: REBUILD_OFFLINE, on: "action" as const, fix: "rebuild" as const, offline: true as const };
        show(reading());
        $("rebuild").click();
        show(reading({ error: offline, rebuildCost: { files: 640, requests: 8, limit: 5000 } }));
        const again = () => all(".strip .acts .btn")[0];
        expect([words(again()), again().classList.contains("primary")]).toEqual(["Try again", true]);
        again().click();
        expect(focused()).toBe("ask-no");
        press("Escape");
        expect([document.querySelector(".ask"), document.activeElement === again()]).toEqual([null, true]);
        again().click();
        $("ask-no").click();
        expect([document.querySelector(".ask"), document.activeElement === again()]).toEqual([null, true]);
    });

    it("keeps Try again on a rebuild's failure the reader stepped away from as it ran: the error names the rebuild", () => {
        show(reading());
        $("rebuild").click();
        show(reading({ rebuilding: "Reading 7 changed files" }));
        press("ArrowRight", document.body);
        show(reading({ current: 5, rebuilding: "Reading 7 changed files" }));
        show(reading({ current: 5, error: { text: REBUILD_OFFLINE, on: "action", fix: "rebuild", offline: true } }));
        expect(all(".strip .acts .btn").map(words)).toEqual(["Try again"]);
    });

    it("offers no Try again on another board's failed rebuild: it would rebuild this one", () => {
        show(reading());
        $("rebuild").click();
        show(reading({ rebuilding: "Reading 7 changed files" }));
        show(reading({ shortRef: "acme/web#7", error: { text: `Couldn't rebuild acme/billing#482. ${OFFLINE}`, on: "action", offline: true } }));
        expect(all(".strip .acts .btn")).toEqual([]);
    });

    it("keeps focus on ✗ through a double click on the strip's Try again: the second click does nothing where it lands", () => {
        show(reading({ error: { text: REBUILD_OFFLINE, on: "action", fix: "rebuild", offline: true }, rebuildCost: { files: 640, requests: 8, limit: 5000 } }));
        all(".strip .acts .btn")[0].click();
        const down = (detail: number) => one(".prhead .title").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail }));
        expect([focused(), down(2), down(1)]).toEqual(["ask-no", false, true]);
        press("Escape");
        expect(down(2)).toBe(true);
    });

    it("says on the strip, in amber, that Drawdy refused a command, naming the menu path whole", () => {
        const error = { text: "Permission needed. PR Blackboard can't clear this board without it.", on: "notice" as const, fix: "permission" as const };
        show(reading({ error }));
        expect([words(document.querySelector(".strip.warn")), document.querySelector(".strip.warn > .warn-mark") !== null, all(".strip .acts .btn")]).toEqual([`${error.text} ${TURN_ON}`, true, []]);
    });
});

describe("token", () => {
    it("keeps the token field masked", () => {
        show(token(access()));
        expect($of("token-input", HTMLInputElement).type).toBe("password");
    });

    it("with none saved, shows how to create one; Save, Enter or a paste sends it, busy but lit while GitHub checks it", async () => {
        show(token(access()));
        expect([words($("token-lead")), all("#howto > li").length, words($("save-token")), focused()]).toEqual([
            "Browse your repositories and open private PRs, with 5,000 GitHub requests an hour instead of 60.",
            5,
            "Save token",
            "token-input",
        ]);
        $of("token-input", HTMLInputElement).value = "github_pat_1";
        $("save-token").click();
        show(token(access({ busy: "checking" })));
        expect([words($("save-token")), $("save-token").getAttribute("aria-disabled"), $of("save-token", HTMLButtonElement).disabled]).toEqual(["Checking with GitHub…", "true", false]);
        $("save-token").click();
        show(token(access({ error: { text: "GitHub refused this token." } })));
        expect([words($("token-error")), focused()]).toEqual(["GitHub refused this token.", "token-input"]);
        press("Enter", $("token-input"));
        await paste("token-input", "github_pat_2");
        expect(sent()).toEqual([
            { type: "save-token", token: "github_pat_1" },
            { type: "save-token", token: "github_pat_1" },
            { type: "save-token", token: "github_pat_2" },
        ]);
    });

    it("rings the field red only for a token that is wrong: Drawdy refusing a save is an amber notice naming the permission, focus kept on the field", () => {
        const invalid = () => [one("#token-foot .field").classList.contains("invalid"), $("token-input").getAttribute("aria-invalid")];
        show(token(access()));
        $of("token-input", HTMLInputElement).value = "github_pat_1";
        $("save-token").click();
        show(token(access({ busy: "checking" })));
        const refused = { text: "Permission needed. PR Blackboard can't save your token without it.", fix: "permission" as const };
        show(token(access({ error: refused })));
        const line = $("token-error");
        expect([invalid(), line.querySelector(".notice.warn") !== null, line.querySelector(".notice > .warn-mark") !== null, words(line), all("#token-error .nowrap").map(words), focused()]).toEqual([
            [false, null],
            true,
            true,
            `${refused.text} ${TURN_ON}`,
            ["Extensions", "PR Blackboard", "Manage permissions"],
            "token-input",
        ]);
        show(token(access({ error: { text: "That's a classic token." } })));
        expect([invalid(), $("token-error").classList.contains("err-text")]).toEqual([[true, "true"], true]);
        show(token(access({ state: "saved", login: "mira", error: { text: "Permission needed. PR Blackboard can't remove your token without it.", fix: "permission" } })));
        expect([one("#account-error .notice.warn") !== null, words($("account-error"))]).toEqual([true, `Permission needed. PR Blackboard can't remove your token without it. ${TURN_ON}`]);
    });

    it("saves a token pasted while the key store loads once it has, as pasted, though the store turns up a saved one", async () => {
        show(token(access({ busy: "loading" })));
        await paste("token-input", "github_pat_new");
        expect(sent()).toEqual([]);
        show(token(SAVED));
        expect(sent()).toEqual([{ type: "save-token", token: "github_pat_new" }]);
    });

    it("says why the reader's last action failed on a strip under the header", () => {
        const text = `Couldn't rebuild acme/billing#482. ${OFFLINE}`;
        show(token(SAVED, { error: { text, on: "action", offline: true } }));
        expect(words(document.querySelector(".strip.bad"))).toBe(text);
        // Its token fix is this view: no button leads to it.
        show(token(REFUSED, { error: { text: "Couldn't rebuild. GitHub refused your token. It may have expired or been revoked.", on: "action", fix: "token" } }));
        expect(all(".strip .btn")).toEqual([]);
    });

    it("lands on the start view once saved, its field focused, and says whose token it is", async () => {
        show(start({ access: access(), requests: null, repos: null }));
        $("access").click();
        show(token(access()));
        $of("token-input", HTMLInputElement).value = "github_pat_1";
        $("save-token").click();
        show(token(access({ busy: "checking" })));
        show(start({ repos: { status: "loading" } }));
        expect([focused(), await status()]).toEqual(["field", "Token saved for @mira. Loading your repositories."]);
    });

    it("with one saved, says whose it is and what it sees; Replace and Remove each open one layer, which Esc closes", () => {
        show(token(SAVED, { requests: { left: 4982, limit: 5000, low: false, ofToken: true, resets: null }, repositories: REPOS.length }));
        expect([words($("account")), words($("manage")), focused()]).toEqual([
            "@mira Sees 4 repositories. 4,982 of 5,000 requests left. Replace Remove",
            "A repository missing? Add it to the token on GitHub: github.com/settings/personal-access-tokens",
            "replace",
        ]);
        $("replace").click();
        expect([words($("replace")), words($("save-token")), focused(), $("steps-toggle").getAttribute("aria-expanded")]).toEqual(["Cancel", "Save new token", "token-input", "false"]);
        press("Escape");
        expect([shown("token-input"), focused()]).toEqual([null, "replace"]);
        $("remove").click();
        expect([words(document.querySelector(".account-card .ask")), focused()]).toEqual(["Remove from Drawdy?", "remove-no"]);
        press("Escape");
        expect(focused()).toBe("remove");
        press("Escape");
        expect(sent()).toEqual([{ type: "back" }]);
    });

    it("goes Back on Esc once Replace's form is gone: signed out, or the token removed mid-replace", () => {
        show(token(SAVED));
        $("replace").click();
        show(token(access({ state: "signed-out", login: "mira" })));
        press("Escape");
        show(token(SAVED));
        $("replace").click();
        $("remove").click();
        $("remove-yes").click();
        show(token(access({ state: "saved", login: "mira", busy: "removing" })));
        show(token(access()));
        $of("token-input", HTMLInputElement).value = "github_pat_half";
        press("Escape", $("token-input"));
        expect([$of("token-input", HTMLInputElement).value, sent()]).toEqual(["github_pat_half", [{ type: "back" }, { type: "remove-token" }, { type: "back" }]]);
    });

    it("says a removed token still works on GitHub, with where to delete it", async () => {
        show(token(SAVED));
        $("remove").click();
        $("remove-yes").click();
        show(token(access({ state: "saved", login: "mira", busy: "removing" })));
        show(token(access()));
        expect([words($("removed")), words($("delete-url")), focused(), await status()]).toEqual([
            "Token removed. It still works on GitHub until you delete it there:",
            "github.com/settings/personal-access-tokens",
            "token-input",
            "Token removed from Drawdy.",
        ]);
        expect(sent()).toEqual([{ type: "remove-token" }]);
    });

    it("for a refused token, names the PR waiting and asks for a new one", () => {
        show(token(REFUSED, { resume: "acme/billing#482" }));
        expect([words($("resume")), words($("account")), shown("replace"), words($("save-token"))]).toEqual([
            "acme/billing#482 opens once your new token is saved.",
            "@mira GitHub refused this token. It may have expired or been revoked. Remove",
            null,
            "Save new token",
        ]);
        show(token(SAVED, { resume: "acme/billing#482" }));
        expect(words($("resume"))).toBe("Edit the token on GitHub, then go back and try acme/billing#482 again.");
    });

    it("signed out of Drawdy or with its key store off, says so with Check again, focused, and no form", async () => {
        show(token(access({ state: "signed-out", login: "mira" })));
        expect([words($("store-notice")), words($("account")), shown("token-input"), focused()]).toEqual(["Sign in to Drawdy to use your token. It's kept in your Drawdy account. Check again", "@mira", null, "recheck"]);
        $("recheck").click();
        show(token(access({ state: "signed-out", login: "mira", busy: "loading" })));
        expect([words($("recheck")), $("recheck").getAttribute("aria-disabled")]).toEqual(["Checking…", "true"]);
        show(token(access({ state: "signed-out", login: "mira" })));
        expect(await status()).toBe("Still signed out of Drawdy.");
        show(token(access({ state: "denied" })));
        expect(words($("store-notice"))).toBe(
            `Turn on Drawdy's key store Your GitHub token is kept there, and it's off for PR Blackboard. ${TURN_ON} Check again`
        );
        expect(sent()).toEqual([{ type: "reload" }]);
    });

    it("opens its guide: four topics, the first open; Back and Esc close it, focus back on Guide", () => {
        show(token(access()));
        $("guide-open").click();
        expect([$("back").getAttribute("aria-label"), words($("token-title")), all(".topic-head").map((b) => [words(b), b.getAttribute("aria-expanded")]), focused()]).toEqual([
            "Back to GitHub token",
            "Token guide",
            [
                ["Create a token", "true"],
                ["Organizations", "false"],
                ["Security", "false"],
                ["Troubleshooting", "false"],
            ],
            "topic-create",
        ]);
        $("topic-orgs").click();
        expect($("topic-orgs-body").hidden).toBe(false);
        press("Escape");
        expect([focused(), shown("guide-body")]).toEqual(["guide-open", null]);
        $("guide-open").click();
        $("back").click();
        expect([focused(), sent()]).toEqual(["guide-open", []]);
    });

    describe("copying a link", () => {
        afterEach(() => {
            Reflect.deleteProperty(document, "execCommand");
        });

        it("copies the plain https link, with a check for a moment", async () => {
            const execCommand = jest.fn(() => true);
            Object.assign(document, { execCommand });
            show(token(access()));
            $("copy-token-url").click();
            expect([execCommand.mock.calls, $("copy-token-url").classList.contains("done"), await status()]).toEqual([[["copy"]], true, "Link copied."]);
        });

        it("keeps the check through the views that come meanwhile, for 1.6 s", () => {
            jest.useFakeTimers();
            Object.assign(document, { execCommand: jest.fn(() => true) });
            show(token(access()));
            $("copy-token-url").click();
            show(token(access()));
            const during = $("copy-token-url").classList.contains("done");
            jest.advanceTimersByTime(1600);
            const after = $("copy-token-url").classList.contains("done");
            jest.useRealTimers();
            expect([during, after, $("copy-token-url").dataset.tip]).toEqual([true, false, "Copy"]);
        });

        it("where the browser won't copy, leaves the link selected and says which keys copy it", async () => {
            show(token(access()));
            $("copy-token-url").click();
            expect([String(document.getSelection()).replace(/\s/g, ""), $("copy-token-url").dataset.tip, await status()]).toEqual([
                "github.com/settings/personal-access-tokens/new?name=PR+Blackboard&contents=read&pull_requests=read",
                "Press Ctrl+C to copy",
                "Link selected. Press Ctrl+C to copy.",
            ]);
        });
    });
});

describe("a view's arrival", () => {
    const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;
    const freeze = <T extends object>(value: T): T => {
        Object.values(value).filter(isObject).forEach(freeze);
        return Object.freeze(value);
    };

    it("leaves the state it is given as it was: the panel keeps the one copy", () => {
        const waiting = { saving: true, queued: "github_pat_new", rechecking: true, removing: true, loading: true, failure: false, arrivedWith: "none" as const };
        const arrivals: [PanelView, PanelView][] = [
            [token(access({ busy: "loading" })), token(SAVED)],
            [loading(), failedOpen(failure("PR not found", "Check the link.", "retry-or-token"))],
            [start(), token(REFUSED)],
            [token(access({ busy: "checking" })), start()],
        ];
        const ui = () => ({ ...INITIAL_UI, notes: {}, openers: {}, token: { ...INITIAL_UI.token, topics: [...INITIAL_UI.token.topics] } });
        expect(arrivals.map(([view, next]) => attempt(() => arrive(freeze({ view, ui: ui(), waiting: { ...waiting } }), next))[0])).toEqual(arrivals.map(() => null));
    });
});
