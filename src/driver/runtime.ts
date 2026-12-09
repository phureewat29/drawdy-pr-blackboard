import type { DriverModule, DriverSubscriptionEvent } from "@drawdy/driver-protocol";
import { createGithub } from "../lib/github/github.ts";
import type { Point } from "../lib/core/geometry.ts";
import type { Result } from "../lib/core/result.ts";
import { createAccess } from "./github/access.ts";
import { appIcon } from "./app-icon.ts";
import { createSweeper } from "./board/board.ts";
import { createChannel } from "./panel/channel.ts";
import { createDdp } from "./host/ddp.ts";
import { markOf } from "./board/elements.ts";
import { DONE, type Done, type Refused } from "./report/failure.ts";
import { createFileReader } from "./github/files.ts";
import { panelMessages } from "./messages.ts";
import { createNavigator } from "./board/navigator.ts";
import { fetchGithubOrJsdelivr } from "./host/network.ts";
import { createOpener } from "./tasks/opener.ts";
import { createParser } from "./parser/parser.ts";
import { quiet } from "./report/progress.ts";
import { serial } from "../lib/core/promises.ts";
import { own } from "../lib/core/maps.ts";
import { noop } from "../vendor/es-toolkit.ts";
import { watchQuota } from "./github/quota.ts";
import { CLOSE_BUTTON, DRAG_HANDLE, createPopover } from "./board/popover.ts";
import { createReviews } from "./github/reviews.ts";
import { createRepos } from "./github/repos.ts";
import { createScreens } from "./panel/screens.ts";
import { createStorage } from "./host/storage.ts";

const ACTION_BUTTON_ID = "pr-blackboard:open";

/** When to retry registering the button, which needs a permission granted only after activation (see `start`). */
const REGISTER_RETRIES_MS = [800, 2000, 4000, 8000, 15000];

type Events = { [E in DriverSubscriptionEvent as E["type"]]: E };

/** What the driver does on each event it subscribed to: the protocol has others, which it never hears. */
type EventHandlers = Partial<{ [T in keyof Events]: (event: Events[T]) => void }>;

export type Runtime = {
    start: () => Promise<void>;
    handle: (event: DriverSubscriptionEvent) => Promise<void>;
};

type Command = () => Promise<Result<unknown, Refused>>;

const inTurn = async (commands: readonly Command[]): Promise<Result<unknown, Refused>> => {
    for (const command of commands) {
        const done = await command();
        if (!done.ok) return done;
    }
    return DONE;
};

const succeeds = async (label: string, commands: readonly Command[]): Promise<boolean> => {
    const done = await inTurn(commands);
    if (!done.ok) console.warn(`[pr-blackboard] ${label} unavailable: ${done.error.message}`);
    return done.ok;
};

export const createRuntime = (args: Parameters<DriverModule["activate"]>[0]): Runtime => {
    const ddp = createDdp(args.issueCommand, args.manifest.driverId);
    const state = { styling: args.styling, registered: false };
    const net = watchQuota(fetchGithubOrJsdelivr);
    // `screens` is made below: these deps may only store `push`, never call it while being made.
    const push = () => screens.push();
    const storage = createStorage(ddp);
    const access = createAccess({ ddp, storage, fetch: net.fetch, changed: push });
    const github = createGithub(net.fetch, access);
    const reviews = createReviews({ github, store: storage, parser: createParser({ storage, fetch: fetchGithubOrJsdelivr, github }), quota: net.quota });
    const pinning = { ddp, generateId: args.generateId };
    const channel = createChannel({ ddp, styling: () => state.styling });
    const popover = createPopover({ ddp, theme: () => state.styling.theme });
    const navigator = createNavigator({ ddp, popover, changed: push, loadReview: (key, sha) => reviews.at(key, sha, quiet), readFile: createFileReader(github) });
    const repos = createRepos({ github, access: access.view, changed: push });
    const screens = createScreens({ channel, navigator, quota: net.quota, access: access.view, repos });
    const sweeper = createSweeper(ddp);
    const opener = createOpener({ ddp, channel, navigator, screens, reviews, pinning, sweeper });
    channel.subscribe(panelMessages({ ddp, navigator, screens, reviews, pinning, sweeper, access, forget: net.forget, repos, opener, queue: serial() }));

    /** On a PR Blackboard element while the start or a repository view shows, the reading view of its board comes back, its Back to that view. */
    const boardClick = async (ids: readonly string[], at: Point): Promise<Done> => {
        const clicked = await navigator.click(ids, at);
        if (!clicked.ok) return clicked;
        if (!clicked.value) return DONE;
        // A click is the reader's next action, as a press in the panel is: a rebuild's error never follows them to another board.
        screens.dismiss();
        const followed = await opener.followBoard();
        if (!followed.ok) return followed;
        const phase = screens.phase();
        if ((phase === "start" || phase === "repo") && navigator.review()) screens.land(screens.here());
        return DONE;
    };

    /** Removed or replaced elements of the board being read: it is read again, and put away when no card is left. */
    const boardChanged = async (elements: readonly { id: string; meta?: unknown }[], replaced: boolean) => {
        if (!replaced && sweeper.isOwnRemoval(elements)) return;
        const on = navigator.board();
        if (!on) return;
        if (!replaced && !elements.some((e) => markOf(e.meta)?.pr === on.key)) return;
        const refreshed = await navigator.refresh();
        if (!refreshed.ok) return refreshed;
        if (refreshed.value) return;
        navigator.set(null);
        if (screens.phase() !== "reading") return screens.push();
        screens.toParent();
        await navigator.closePopover();
    };

    const registerButton = async () => {
        state.registered ||= await succeeds("panel button", [() => ddp.call({ type: "command:dom:create-action-button", req: { domElementId: ACTION_BUTTON_ID, svg: appIcon(20) } })]);
    };

    /**
     * Registers the button and every subscription the board needs, so the board works without the panel: after a
     * reload, or for a teammate. Subscriptions need only their permission declared, which Drawdy grants at install.
     * The button spends the dom permission, granted on install only after activation, so it is retried until it
     * lands. Nothing here may reject `activate`, or Drawdy fails the install.
     */
    const start = async () => {
        await succeeds("subscriptions", [
            () => ddp.call({ type: "subscription:dom:element-clicked", req: { domElementId: ACTION_BUTTON_ID } }),
            () => ddp.call({ type: "subscription:webview:message", req: { webviewDomId: channel.id } }),
            () => ddp.call({ type: "subscription:dom:theme-changed" }),
            () => ddp.call({ type: "subscription:dom:element-clicked", req: { domElementId: CLOSE_BUTTON } }),
            () => ddp.call({ type: "subscription:dom:drag", req: { domElementId: DRAG_HANDLE } }),
        ]);
        await succeeds("board subscriptions", [
            () => ddp.call({ type: "subscription:scene:click", req: {} }),
            () => ddp.call({ type: "subscription:scene:elements-removed", req: { properties: ["meta"] } }),
            () => ddp.call({ type: "subscription:scene:elements-replaced", req: { properties: ["meta"] } }),
            () => ddp.call({ type: "subscription:keyboard:control-keys" }),
        ]);
        await registerButton();
        const retry = () => {
            if (!state.registered) void registerButton();
        };
        if (!state.registered) REGISTER_RETRIES_MS.forEach((ms) => setTimeout(retry, ms));
    };

    // Long actions are not awaited here, so events keep flowing while they run. Events come from this reader's own gestures only.
    const EVENTS: EventHandlers = {
        "subscription:dom:theme-changed": (event) => {
            state.styling = event.body.styling;
            popover.retheme();
            channel.pushTheme();
        },
        "subscription:dom:element-clicked": (event) => {
            if (event.body.domElementId === ACTION_BUTTON_ID) return void screens.safely(opener.openPanel);
            if (event.body.domElementId === CLOSE_BUTTON) return void screens.safely(navigator.closePopover);
        },
        "subscription:webview:message": (event) => {
            if (event.body.webviewDomId === channel.id) channel.receive(event.body.message);
        },
        "subscription:scene:click": (event) => void screens.safely(() => boardClick(event.body.drawdyElementIds, event.body.cursor.canvasSpace)),
        // View file's pane pans and zooms with the board; these subscriptions live only while it is open.
        "subscription:camera:moved-rapid": (event) => popover.follow(event.body),
        "subscription:dom:screen-resized": (event) => popover.resize(event.body),
        "subscription:dom:drag": (event) => popover.drag(event.body),
        "subscription:keyboard:control-keys": (event) => {
            if (event.body.key === "escape") void screens.safely(navigator.closePopover);
        },
        "subscription:scene:elements-removed": (event) => void screens.safely(() => boardChanged(event.body.drawdyElements, false)),
        "subscription:scene:elements-replaced": (event) => void screens.safely(() => boardChanged(event.body.drawdyElements, true)),
    };

    const dispatch = <T extends keyof Events>(type: T, event: Events[T]): void => (own(EVENTS, type) ?? noop)(event);

    return { start, handle: async (event) => dispatch(event.type, event) };
};
