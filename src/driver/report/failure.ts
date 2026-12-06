/** Why something the reader asked for failed, as plain data: `words.ts` says it. */

import type { DriverCommand, ProtocolCommandError } from "@drawdy/driver-protocol";
import type { GithubFailure } from "../../lib/github/github.ts";
import { err, ok, resultOf, type Result } from "../../lib/core/result.ts";
import { messageOf } from "../../lib/core/text.ts";

/** Drawdy refused `command`: its protocol error's `type`, and its words. */
export type Refused = { kind: "refused"; command: DriverCommand["type"]; type: ProtocolCommandError["type"]; message: string };

export type Failure =
    | GithubFailure
    | Refused
    /** Already in the reader's words; `title` heads a failed open's annotation. */
    | { kind: "in-words"; message: string; title?: string }
    /** What should not happen, a bug among them: the reader sees its message. */
    | { kind: "unexpected"; message: string };

/** Every kind of failure GitHub's client gives. */
const GITHUB_KINDS = { "not-found": true, "rate-limited": true, "no-access": true, network: true, http: true, unreadable: true } satisfies Record<GithubFailure["kind"], true>;

export const isGithubFailure = (why: Failure): why is GithubFailure => Object.hasOwn(GITHUB_KINDS, why.kind);

export type Done = Result<void, Failure>;

export const DONE: Result<void, never> = ok(undefined);

export const inWords = (message: string, title?: string): Failure => ({ kind: "in-words", message, ...(title ? { title } : {}) });

/** A thrown value kept as its message, logged once here with its stack, where the value itself is dropped. */
export const unexpected = (thrown: unknown): Failure => {
    console.error("[pr-blackboard]", thrown);
    return { kind: "unexpected", message: messageOf(thrown) };
};

/** Logs a failure the reader is shown; an unexpected one was logged with its stack where it was caught. */
export const logShown = (failure: Failure): void => {
    if (failure.kind !== "unexpected") console.error("[pr-blackboard]", failure);
};

/** Runs an action at its edge: a bug it throws comes back as `unexpected`, so the panel never waits on it forever. */
export const settle = async <R extends Result<unknown, Failure> | void>(action: () => Promise<R>): Promise<R | Result<never, Failure>> => {
    const settled = await resultOf(action);
    return settled.ok ? settled.value : err(unexpected(settled.error));
};
