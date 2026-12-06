/**
 * The parser worker's lifetime: started from its script (`../worker/script.ts`) on the first message, ended once idle a
 * while, and ended at once when it breaks. Messages from a worker that was ended count for nothing.
 */

import { err, ok, type Result } from "../../lib/core/result.ts";
import { attempt } from "../../vendor/es-toolkit.ts";
import type { FromWorker, ToWorker } from "../../worker/protocol.ts";
import { WORKER_SCRIPT } from "../../worker/script.ts";
import { DONE, inWords, type Failure } from "../report/failure.ts";
import { PARSER_FAILED } from "../report/words.ts";

/** The driver's end of a channel to the worker's side; `close` ends a real worker. */
export type Port = { post: (message: ToWorker) => void; close?: () => void };

/** Starts the worker's side, or says in words why it can't: `receive` gets each message it sends, and `broken` why it can't run at all. */
export type Connect = (receive: (message: FromWorker) => void, broken: (why: string) => void) => Result<Port, Failure>;

/** How long an idle worker lives. Drawdy tells a driver nothing when it unloads, so a reloaded driver's worker ends on its own. */
const IDLE_MS = 30_000;

const NO_WORKER = inWords("PR Blackboard can't start its parser in this browser.", PARSER_FAILED);

export const connectWorker: Connect = (receive, broken) => {
    if (typeof Worker !== "function") return err(NO_WORKER);
    const url = URL.createObjectURL(new Blob([WORKER_SCRIPT], { type: "text/javascript" }));
    const [refused, worker] = attempt(() => new Worker(url));
    if (!worker) {
        URL.revokeObjectURL(url);
        console.warn("[pr-blackboard] no parser worker", refused);
        return err(NO_WORKER);
    }
    // The script is read once the worker runs it, which its first message shows.
    worker.onmessage = (e: MessageEvent<FromWorker>) => {
        URL.revokeObjectURL(url);
        receive(e.data);
    };
    worker.onerror = (e) => {
        e.preventDefault();
        URL.revokeObjectURL(url);
        broken(e.message || "the parser worker failed");
    };
    worker.onmessageerror = () => broken("a message from the parser worker couldn't be read");
    return ok({ post: (message) => worker.postMessage(message), close: () => worker.terminate() });
};

type WorkerLink = {
    /** Sends to the worker, started if none runs; in words when none can start. */
    post: (message: ToWorker) => Result<void, Failure>;
    /** An open begins: the worker isn't ended while it runs. */
    busy: () => void;
    /** The open ended: the worker ends once it has been idle a while. */
    rest: () => void;
};

/** `receive` gets the current worker's messages with its port, to answer on; `broken` hears that it broke, after it was ended. */
export const createWorkerLink = ({ connect, receive, broken }: { connect: Connect; receive: (to: Port, message: FromWorker) => void; broken: () => void }): WorkerLink => {
    const state: { port: Port | null; idle: ReturnType<typeof setTimeout> | null } = { port: null, idle: null };

    const end = () => {
        state.port?.close?.();
        state.port = null;
    };

    const open = (): Result<Port, Failure> => {
        const opened: Result<Port, Failure> = connect(
            (message) => {
                if (opened.ok && state.port === opened.value) receive(opened.value, message);
            },
            (why) => {
                if (!opened.ok || state.port !== opened.value) return;
                console.warn("[pr-blackboard] the parser worker stopped:", why);
                end();
                broken();
            }
        );
        return opened;
    };

    return {
        post: (message) => {
            const opened = state.port ? ok(state.port) : open();
            if (!opened.ok) return opened;
            state.port = opened.value;
            opened.value.post(message);
            return DONE;
        },
        busy: () => {
            if (state.idle) clearTimeout(state.idle);
        },
        rest: () => {
            if (state.port?.close) state.idle = setTimeout(end, IDLE_MS);
        },
    };
};
