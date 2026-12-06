/**
 * The reader's GitHub token, which opens private PRs and raises GitHub's limit to 5,000 requests an hour. It lives in
 * Drawdy's secure key store, in the reader's Drawdy account. Drawdy asks for that store's permission on first use and
 * answers over the network, so it is read only when a GitHub request or the token view needs it, and only once this
 * device's note (`kv-storage`) says a token was saved: a reader who never adds one is never asked. The token never
 * goes back to the panel.
 */

import { tokenOwner, type Auth, type Fetch } from "../../lib/github/github.ts";
import { startOnce } from "../../lib/core/promises.ts";
import type { AccessView } from "../../shared/protocol.ts";
import type { Ddp } from "../host/ddp.ts";
import { createKeyStore, type Refusal } from "../host/key-store.ts";
import type { Storage } from "../host/storage.ts";
import { permissionNeeded, sentenceOf } from "../report/words.ts";

/** The most the secure key store holds in one value. */
const MAX_BYTES = 1024;

export type Access = Auth & {
    view: () => AccessView;
    /** Reads this device's note, once: whether a token was saved here, and whose it is. */
    start: () => Promise<void>;
    /** For the token view: reads the store whatever the note says, and asks GitHub whose the token is. */
    load: () => Promise<void>;
    /** Checks a pasted token with GitHub, then saves it. Resolves whether it was saved; why not shows in `view().error`. */
    save: (token: string) => Promise<boolean>;
    remove: () => Promise<void>;
};

type Said = NonNullable<AccessView["error"]>;

const SAVE_REFUSED: Record<Refusal, Said> = {
    "signed-out": { text: "Sign in to Drawdy to save your token. It's kept in your Drawdy account." },
    denied: { text: sentenceOf(permissionNeeded("command:secure-key-store:set")), fix: "permission" },
    failed: { text: "Drawdy couldn't save the token. Try again." },
};

const REMOVE_REFUSED: Record<Refusal, Said> = {
    "signed-out": { text: "Sign in to Drawdy to remove your token." },
    denied: { text: sentenceOf(permissionNeeded("command:secure-key-store:delete")), fix: "permission" },
    failed: { text: "Drawdy couldn't remove the token. Try again." },
};

const CHECK_FAILED = {
    refused: "GitHub refused this token. Check that you copied all of it, and that it hasn't expired.",
    unreachable: "Couldn't reach GitHub to check the token. Try again.",
};

/** Why a pasted token isn't a fine-grained GitHub token, found before anything is sent; null when it may be one. */
const malformed = (token: string): string | null => {
    if (!token) return "Paste a token first.";
    // A classic token can change repositories.
    if (token.startsWith("ghp_")) return "That's a classic token, which can't be read-only for private repositories. Create a fine-grained token instead. See Guide.";
    if (!token.startsWith("github_pat_") || /\s/.test(token) || new TextEncoder().encode(token).length > MAX_BYTES)
        return "That doesn't look like a fine-grained GitHub token. Those start with github_pat_. Copy it again from GitHub.";
    return null;
};

type Session = {
    /** This device's note of a saved token, from storage or the store, and whose it is once GitHub has said. */
    noted: { login: string | null } | null;
    /** The token, once read: null when the store has none, undefined before it is read. */
    secret: Promise<string | null> | undefined;
    /** A token GitHub turned down this session: it isn't sent again. */
    refused: string | null;
    shown: Pick<AccessView, "busy" | "error">;
};

export const createAccess = ({ ddp, storage, fetch, changed }: { ddp: Ddp; storage: Pick<Storage, "tokenNote" | "noteToken">; fetch: Fetch; changed: () => void }): Access => {
    const keyStore = createKeyStore(ddp);
    const session: Session = { noted: null, secret: undefined, refused: null, shown: { busy: null, error: null } };

    const set = (next: Partial<Pick<AccessView, "busy" | "error">>) => {
        session.shown = { ...session.shown, ...next };
        changed();
    };

    const refuse = (next: Partial<Pick<AccessView, "busy" | "error">>): false => {
        set(next);
        return false;
    };

    const keepNote = async (next: { login: string | null } | null) => {
        session.noted = next;
        await storage.noteToken(next);
    };

    /** The token in the store. A store that has none clears the note: the token was removed in Drawdy's Keys. */
    const readStore = async (): Promise<string | null> => {
        const got = await keyStore.read();
        if (got && !got.token && session.noted) await keepNote(null);
        return got?.token ?? null;
    };

    const start = startOnce(async () => {
        const kept = await storage.tokenNote();
        if (kept && !session.noted) session.noted = kept;
    });

    const token = async (): Promise<string | null> => {
        await start();
        if (session.secret === undefined && !session.noted) return null;
        session.secret ??= readStore();
        const got = await session.secret;
        return got && got !== session.refused ? got : null;
    };

    /** Asks GitHub whose `got` is: one it refuses isn't sent again, and the note takes the name it gives. Out of reach, the note's name stands until it answers. */
    const learnOwner = async (got: string) => {
        const who = await tokenOwner(fetch, got);
        const login = typeof who === "object" ? who.login : null;
        if (who === "refused") session.refused = got;
        if (login !== null) session.refused = null;
        const { noted } = session;
        if (!noted || (login !== null && login !== noted.login)) await keepNote({ login: login ?? noted?.login ?? null });
    };

    const load = async () => {
        await start();
        set({ busy: "loading", error: null });
        session.secret = readStore();
        const got = await session.secret;
        if (got) await learnOwner(got);
        set({ busy: null });
    };

    const save = async (pasted: string): Promise<boolean> => {
        const candidate = pasted.trim();
        const wrong = malformed(candidate);
        if (wrong) return refuse({ error: { text: wrong } });
        set({ busy: "checking", error: null });
        const who = await tokenOwner(fetch, candidate);
        if (typeof who === "string") return refuse({ busy: null, error: { text: CHECK_FAILED[who] } });
        const stored = await keyStore.save(candidate);
        if (!stored.ok) return refuse({ busy: null, error: SAVE_REFUSED[stored.error] });
        session.secret = Promise.resolve(candidate);
        session.refused = null;
        await keepNote({ login: who.login });
        set({ busy: null, error: null });
        return true;
    };

    const remove = async () => {
        set({ busy: "removing", error: null });
        const removed = await keyStore.remove();
        if (!removed.ok) return set({ busy: null, error: REMOVE_REFUSED[removed.error] });
        session.secret = Promise.resolve(null);
        session.refused = null;
        await keepNote(null);
        set({ busy: null });
    };

    const state = (): AccessView["state"] => {
        const blocked = keyStore.blocked();
        if (blocked) return blocked;
        if (!session.noted) return "none";
        return session.refused ? "refused" : "saved";
    };

    const view = (): AccessView => ({ state: state(), login: session.noted?.login ?? null, ...session.shown });

    return {
        token,
        refused: (t) => {
            if (session.refused === t) return;
            session.refused = t;
            changed();
        },
        view,
        start,
        load,
        save,
        remove,
    };
};
