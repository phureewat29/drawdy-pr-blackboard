/**
 * The driver's end of the panel: creates the webview, waits for its script to announce `ready`, queues messages
 * until then, and checks every message coming back against the protocol.
 */

import type { ModuleStyling } from "@drawdy/driver-protocol";
import { err } from "../../lib/core/result.ts";
import type { DriverToWebview, WebviewToDriver } from "../../shared/protocol.ts";
import * as z from "../../vendor/zod.ts";
import { themeCss, webviewHtml } from "../../webview/page.ts";
import type { Ddp } from "../host/ddp.ts";
import { EXAMPLES } from "./examples.ts";
import { DONE, unexpected, type Done } from "../report/failure.ts";

/** The panel's messages, checked as they arrive: the protocol's `WebviewToDriver`, which the check below holds it to both ways. */
const webviewToDriver = z.discriminatedUnion("type", [
    z.object({ type: z.literal("ready") }),
    z.object({ type: z.literal("open"), url: z.string() }),
    z.object({ type: z.literal("repo"), owner: z.string(), name: z.string() }),
    z.object({ type: z.literal("more"), list: z.enum(["repos", "open", "closed"]) }),
    z.object({ type: z.literal("reload") }),
    z.object({ type: z.literal("next") }),
    z.object({ type: z.literal("previous") }),
    z.object({ type: z.literal("overview") }),
    z.object({ type: z.literal("description") }),
    z.object({ type: z.literal("follow"), link: z.string() }),
    z.object({ type: z.literal("view-file") }),
    z.object({ type: z.literal("rebuild") }),
    z.object({ type: z.literal("clear") }),
    z.object({ type: z.literal("close") }),
    z.object({ type: z.literal("token") }),
    z.object({ type: z.literal("back") }),
    z.object({ type: z.literal("save-token"), token: z.string() }),
    z.object({ type: z.literal("remove-token") }),
]);

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
true satisfies Same<z.Infer<typeof webviewToDriver>, WebviewToDriver>;

const WEBVIEW_ID = "pr-blackboard:panel";
/** How long a new webview gets to start its script. */
const START_TIMEOUT_MS = 20_000;

export type Channel = {
    id: string;
    isReady: () => boolean;
    /** Opens the panel, or brings it back, once its script is listening. */
    open: () => Promise<Done>;
    post: (message: DriverToWebview) => void;
    /** Feeds in a `subscription:webview:message` body. */
    receive: (raw: unknown) => void;
    subscribe: (handler: (message: WebviewToDriver) => void) => void;
    pushTheme: () => void;
};

/** The panel's script: listening, or not yet, with the messages held for it and the opens waiting on it. */
type Script = { ready: true } | { ready: false; queued: DriverToWebview[]; waiters: (() => void)[] };

const READY: Script = { ready: true };

/** The messages held for a script not yet listening, with `message` added: only the latest of each kind matters, the theme aside. */
const held = (queued: readonly DriverToWebview[], message: DriverToWebview): DriverToWebview[] => [...queued.filter((m) => m.type !== message.type || m.type === "theme"), message];

/** The panel's script, and the open under way, which every open asked for meanwhile shares. */
type ChannelState = { script: Script; opening: Promise<Done> | null };

export const createChannel = (deps: { ddp: Ddp; styling: () => ModuleStyling }): Channel => {
    const { ddp, styling } = deps;
    const id = WEBVIEW_ID;
    const state: ChannelState = { script: { ready: false, queued: [], waiters: [] }, opening: null };
    const handlers = new Set<(message: WebviewToDriver) => void>();

    const send = (message: DriverToWebview) => ddp.tryCall({ type: "command:webview:post-message", req: { webviewDomId: id, message } });
    const sendTheme = () => send({ type: "theme", css: themeCss(styling()) });

    const post = (message: DriverToWebview) => {
        const { script } = state;
        if (script.ready) return void send(message);
        state.script = { ...script, queued: held(script.queued, message) };
    };

    const markReady = () => {
        const { script } = state;
        if (script.ready) return;
        state.script = READY;
        void sendTheme();
        script.queued.forEach((message) => void send(message));
        script.waiters.forEach((wake) => wake());
    };

    const waitReady = () =>
        new Promise<Done>((resolve) => {
            const { script } = state;
            if (script.ready) return resolve(DONE);
            const timer = setTimeout(() => resolve(err(unexpected(new Error("The PR Blackboard panel did not start")))), START_TIMEOUT_MS);
            const wake = () => {
                clearTimeout(timer);
                resolve(DONE);
            };
            state.script = { ...script, waiters: [...script.waiters, wake] };
        });

    // Drawdy removes a driver's webview along with the driver, so a webview with this id is always this driver's own:
    // new, or reopened after the user closed the panel (it keeps its state while hidden).
    const create = async (): Promise<Done> => {
        const created = await ddp.call({ type: "command:webview:create", req: { webviewDomId: id, htmlContent: webviewHtml(styling(), EXAMPLES), keepStateWhenClosed: true } });
        return created.ok ? waitReady() : created;
    };

    const open = () => {
        state.opening ??= create().finally(() => {
            state.opening = null;
        });
        return state.opening;
    };

    const receive = (raw: unknown) => {
        const message = webviewToDriver.safeParse(raw).data;
        if (!message) {
            console.warn(`[pr-blackboard] ignored a malformed webview message: ${JSON.stringify(raw)?.slice(0, 300)}`);
            return;
        }
        if (message.type === "ready") markReady();
        handlers.forEach((handler) => handler(message));
    };

    return {
        id,
        isReady: () => state.script.ready,
        open,
        post,
        receive,
        subscribe: (handler) => void handlers.add(handler),
        pushTheme: () => {
            if (state.script.ready) void sendTheme();
        },
    };
};
