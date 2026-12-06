/**
 * Drawdy's secure key store, where the GitHub token lives, and why it refused its last command while the reader can
 * fix that: signed out of Drawdy, or the store turned down for PR Blackboard.
 */

import { err, type Result } from "../../lib/core/result.ts";
import type { Ddp } from "./ddp.ts";
import { DONE, type Refused } from "../report/failure.ts";

/** The token's key in the secure key store, as Drawdy's Extensions › Keys lists it. */
const TOKEN_KEY = "github-token";

export type Refusal = "signed-out" | "denied" | "failed";

/** A reader signed out of Drawdy is refused in words asking them to sign in: Drawdy shows its sign-in prompt beside them. */
const refusalOf = (refused: Refused): Refusal => {
    if (/sign in/i.test(refused.message)) return "signed-out";
    return refused.type === "unauthorized" ? "denied" : "failed";
};

type KeyStore = {
    /** The token in the store, or null when it has none; null in place of the answer when the store refused. */
    read: () => Promise<{ token: string | null } | null>;
    save: (token: string) => Promise<Result<void, Refusal>>;
    remove: () => Promise<Result<void, Refusal>>;
    /** Why the last command was refused, when the reader can fix it. */
    blocked: () => Exclude<Refusal, "failed"> | null;
};

export const createKeyStore = (ddp: Ddp): KeyStore => {
    const last: { blocked: Exclude<Refusal, "failed"> | null } = { blocked: null };

    const noted = (what: string, called: Result<unknown, Refused>): Result<void, Refusal> => {
        last.blocked = null;
        if (called.ok) return DONE;
        const refusal = refusalOf(called.error);
        if (refusal === "failed") console.warn(`[pr-blackboard] couldn't ${what} the GitHub token`, called.error);
        else last.blocked = refusal;
        return err(refusal);
    };

    return {
        read: async () => {
            const called = await ddp.call({ type: "command:secure-key-store:get", req: { key: TOKEN_KEY } });
            noted("read", called);
            return called.ok ? { token: called.value.got ?? null } : null;
        },
        save: async (token) => noted("save", await ddp.call({ type: "command:secure-key-store:set", req: { key: TOKEN_KEY, value: token } })),
        remove: async () => noted("remove", await ddp.call({ type: "command:secure-key-store:delete", req: { key: TOKEN_KEY } })),
        blocked: () => last.blocked,
    };
};
