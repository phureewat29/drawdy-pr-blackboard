import { describe, expect, it } from "@jest/globals";
import { fakeHost, keptStorage } from "../../test/fake-host.ts";
import { createAccess } from "./access.ts";
import type { Handlers } from "../host/ddp.ts";
import { createStorage } from "../host/storage.ts";
import { permissionNeeded, sentenceOf } from "../report/words.ts";
import { noop } from "../../vendor/es-toolkit.ts";

const TOKEN = "github_pat_11AAAAAAA0123456789abcdef";
/** The token's key in the secure key store, as Drawdy's Extensions › Keys lists it. */
const TOKEN_KEY = "github-token";

/** A protocol error as Drawdy's command channel gives one: the secure key store answers `runtime` when signed out. */
const protocolFailure = (type: string, message: string) => (): never => {
    throw new Error(message, { cause: { type, message } });
};

/** GitHub's `/user`: the login for `TOKEN`, 401 for any other token. Records the Authorization header of each request. */
const github = () => {
    const sent: (string | undefined)[] = [];
    const fetch = async (url: string, init?: { headers?: Record<string, string> }) => {
        sent.push(init?.headers?.Authorization);
        if (!url.endsWith("/user")) throw new Error(`unexpected ${url}`);
        return init?.headers?.Authorization === `Bearer ${TOKEN}` ? new Response(JSON.stringify({ login: "ada" })) : new Response("{}", { status: 401 });
    };
    return { fetch, sent };
};

/** Access over a fake host with a kv-storage and a secure key store, each a map this test can look into. */
const setup = (options: { note?: Record<string, unknown>; secret?: string; store?: Handlers } = {}) => {
    const kept = new Map<string, Record<string, unknown>>(options.note === undefined ? [] : [["github-token-owner", options.note]]);
    const secrets = new Map<string, string>(options.secret === undefined ? [] : [[TOKEN_KEY, options.secret]]);
    const host = fakeHost(undefined, {
        ...keptStorage(kept),
        "command:kv-storage:delete": (req) => ({ deleted: kept.delete(req.key) }),
        "command:secure-key-store:get": (req) => (secrets.has(req.key) ? { got: secrets.get(req.key) } : {}),
        "command:secure-key-store:set": (req) => void secrets.set(req.key, req.value),
        "command:secure-key-store:delete": (req) => ({ deleted: secrets.delete(req.key) }),
        ...options.store,
    });
    const net = github();
    const access = createAccess({ ddp: host.ddp, storage: createStorage(host.ddp), fetch: net.fetch, changed: noop });
    const storeCalls = () => host.calls.filter((c) => c.type.startsWith("command:secure-key-store:")).map((c) => c.type);
    return { access, host, kept, secrets, net, storeCalls };
};

describe("the GitHub token", () => {
    it("never touches the key store on a device that saved no token, so a reader who never adds one is never asked", async () => {
        const { access, storeCalls } = setup({ secret: TOKEN });
        await access.start();
        expect(await access.token()).toBeNull();
        expect(access.view()).toEqual({ state: "none", login: null, busy: null, error: null });
        expect(storeCalls()).toEqual([]);
    });

    it("reads the store once a device's note says a token was saved, and keeps it for the session", async () => {
        const { access, storeCalls } = setup({ note: { login: "ada" }, secret: TOKEN });
        await access.start();
        expect(access.view()).toMatchObject({ state: "saved", login: "ada" });
        expect([await access.token(), await access.token()]).toEqual([TOKEN, TOKEN]);
        expect(storeCalls()).toEqual(["command:secure-key-store:get"]);
    });

    it("forgets the note when the store has no token: it was removed in Drawdy's Keys", async () => {
        const { access, kept } = setup({ note: { login: "ada" } });
        expect(await access.token()).toBeNull();
        expect(access.view().state).toBe("none");
        expect(kept.has("github-token-owner")).toBe(false);
    });

    it("checks a pasted token with GitHub before it saves it, then notes whose it is on this device", async () => {
        const { access, secrets, kept, net } = setup();
        expect(await access.save(`  ${TOKEN}\n`)).toBe(true);
        expect(net.sent).toEqual([`Bearer ${TOKEN}`]);
        expect(secrets.get(TOKEN_KEY)).toBe(TOKEN);
        expect(kept.get("github-token-owner")).toEqual({ login: "ada" });
        expect(access.view()).toEqual({ state: "saved", login: "ada", busy: null, error: null });
        expect(await access.token()).toBe(TOKEN);
    });

    const NOT_FINE_GRAINED = "That doesn't look like a fine-grained GitHub token. Those start with github_pat_. Copy it again from GitHub.";

    it.each([
        ["nothing", "", "Paste a token first."],
        ["a classic token, which can't be read-only", "ghp_0123456789abcdefghijklmnopqrstuvwxyzAB", "That's a classic token, which can't be read-only for private repositories. Create a fine-grained token instead. See Guide."],
        ["another kind of token", "gho_0123456789abcdefghijklmnopqrstuvwxyzAB", NOT_FINE_GRAINED],
        ["a token with a space in it", "github_pat_two words", NOT_FINE_GRAINED],
        ["a token too long for the key store", `github_pat_${"a".repeat(1014)}`, NOT_FINE_GRAINED],
    ])("refuses %s before sending it anywhere, and says why", async (_what, pasted, error) => {
        const { access, secrets, net } = setup();
        expect(await access.save(pasted)).toBe(false);
        expect(access.view()).toEqual({ state: "none", login: null, busy: null, error: { text: error } });
        expect([net.sent, secrets.size]).toEqual([[], 0]);
    });

    it("saves nothing GitHub refuses, and says why", async () => {
        const { access, secrets, net } = setup();
        expect(await access.save("github_pat_wrong")).toBe(false);
        expect(net.sent).toEqual(["Bearer github_pat_wrong"]);
        expect(access.view()).toMatchObject({ state: "none", busy: null, error: { text: expect.stringMatching(/^GitHub refused this token\./) } });
        expect(secrets.size).toBe(0);
    });

    it("asks a signed-out reader to sign in to Drawdy, where the token is kept", async () => {
        const { access, secrets } = setup({ store: { "command:secure-key-store:set": protocolFailure("runtime", "Sign in to save extension keys") } });
        expect(await access.save(TOKEN)).toBe(false);
        expect(access.view()).toMatchObject({ state: "signed-out", error: { text: "Sign in to Drawdy to save your token. It's kept in your Drawdy account." } });
        expect(secrets.size).toBe(0);
    });

    it("says when the reader turned down Drawdy's key store, and clears it once a read is allowed", async () => {
        const store = { allowed: false };
        const { access } = setup({
            secret: TOKEN,
            store: {
                "command:secure-key-store:get": (req) => {
                    if (!store.allowed) protocolFailure("unauthorized", "Permission denied")();
                    return { got: req.key === TOKEN_KEY ? TOKEN : undefined };
                },
            },
        });
        await access.load();
        expect(access.view()).toEqual({ state: "denied", login: null, busy: null, error: null });
        store.allowed = true;
        await access.load();
        expect(access.view()).toMatchObject({ state: "saved", login: "ada" });
    });

    it("stops sending a token GitHub refused, and says so until it is replaced", async () => {
        const { access } = setup({ note: { login: "ada" }, secret: TOKEN });
        expect(await access.token()).toBe(TOKEN);
        access.refused(TOKEN);
        expect(await access.token()).toBeNull();
        expect(access.view()).toMatchObject({ state: "refused", login: "ada" });
        await access.save(TOKEN);
        expect(access.view().state).toBe("saved");
        expect(await access.token()).toBe(TOKEN);
    });

    it("finds a token saved on another device when the token view opens, and learns whose it is", async () => {
        const { access, kept } = setup({ secret: TOKEN });
        await access.load();
        expect(access.view()).toMatchObject({ state: "saved", login: "ada", busy: null });
        expect(kept.get("github-token-owner")).toEqual({ login: "ada" });
        expect(await access.token()).toBe(TOKEN);
    });

    it("says why a removal was refused: the key store turned down, or the reader signed out", async () => {
        const store: { refusal: (() => never) | null } = { refusal: protocolFailure("unauthorized", "Permission denied") };
        const { access, secrets } = setup({
            note: { login: "ada" },
            secret: TOKEN,
            store: { "command:secure-key-store:delete": (req) => (store.refusal ? store.refusal() : { deleted: secrets.delete(req.key) }) },
        });
        await access.start();
        await access.remove();
        expect(access.view()).toEqual({ state: "denied", login: "ada", busy: null, error: { text: sentenceOf(permissionNeeded("command:secure-key-store:delete")), fix: "permission" } });
        store.refusal = protocolFailure("runtime", "Sign in to remove extension keys");
        await access.remove();
        expect(access.view()).toMatchObject({ state: "signed-out", error: { text: "Sign in to Drawdy to remove your token." } });
        store.refusal = null;
        await access.remove();
        expect(access.view()).toEqual({ state: "none", login: null, busy: null, error: null });
    });

    it("removes the token from the store and the note, and sends none after", async () => {
        const { access, secrets, kept } = setup({ note: { login: "ada" }, secret: TOKEN });
        await access.remove();
        expect(secrets.size).toBe(0);
        expect(kept.has("github-token-owner")).toBe(false);
        expect(access.view().state).toBe("none");
        expect(await access.token()).toBeNull();
    });
});
