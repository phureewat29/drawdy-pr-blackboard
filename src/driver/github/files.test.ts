import { describe, expect, it, jest } from "@jest/globals";
import { createGithub } from "../../lib/github/github.ts";
import { createFileReader } from "./files.ts";

const files: Record<string, string> = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`src/f${i}.ts`, `export const f${i} = ${i}\n`]));

/** raw.githubusercontent.com serving `files` at one commit, its requests counted; `down` answers every request with a network error. */
const rawHost = () => {
    const asked: string[] = [];
    const net = { down: false };
    const fetch = jest.fn(async (url: string) => {
        asked.push(url);
        if (net.down) throw new TypeError("Failed to fetch");
        const path = decodeURIComponent(url.split("/sha1/")[1] ?? "");
        return files[path] === undefined ? new Response("", { status: 404 }) : new Response(files[path]);
    });
    const read = createFileReader(createGithub(fetch));
    return { read: (path: string, repo = "honojs/hono") => read(repo, "sha1", path, false), asked, setDown: (value: boolean) => (net.down = value) };
};

describe("the files View full file reads", () => {
    it("reads each file at its commit from raw.githubusercontent.com once a session", async () => {
        const { read, asked } = rawHost();
        expect(await read("src/f0.ts")).toBe(files["src/f0.ts"]);
        expect(await read("src/f0.ts")).toBe(files["src/f0.ts"]);
        expect(asked).toEqual(["https://raw.githubusercontent.com/honojs/hono/sha1/src/f0.ts"]);
        // Asked for twice at once: one request.
        const both = await Promise.all([read("src/f1.ts"), read("src/f1.ts")]);
        expect(both).toEqual([files["src/f1.ts"], files["src/f1.ts"]]);
        expect(asked).toHaveLength(2);
        // Another repository, a fork say, is another file.
        await read("src/f0.ts", "someone/hono");
        expect(asked).toHaveLength(3);
    });

    it("answers null when GitHub doesn't send a file, and tries again on the next ask", async () => {
        const { read, asked, setDown } = rawHost();
        expect(await read("src/gone.ts")).toBeNull();
        setDown(true);
        expect(await read("src/f0.ts")).toBeNull();
        setDown(false);
        expect(await read("src/f0.ts")).toBe(files["src/f0.ts"]);
        expect(asked.filter((url) => url.endsWith("/src/f0.ts"))).toHaveLength(2);
        // A path no URL can hold rejects in `raw`: that is nothing sent too.
        expect(await read("src/\ud800.ts")).toBeNull();
    });

    it("logs why GitHub refused a private repository's file, and nothing for a file it hasn't got", async () => {
        const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        const { read } = rawHost();
        await read("src/gone.ts");
        expect(warn).not.toHaveBeenCalled();
        const limited = createFileReader(createGithub(async () => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } })));
        expect(await limited("acme/billing", "sha1", "src/f0.ts", true)).toBeNull();
        expect(warn.mock.calls).toEqual([["[pr-blackboard] couldn't read src/f0.ts at sha1", { kind: "rate-limited", resetAt: null, token: "none" }]]);
        warn.mockRestore();
    });

    it("keeps the 24 files last asked for, a file asked again the newest", async () => {
        const { read, asked } = rawHost();
        for (let i = 0; i < 24; i++) await read(`src/f${i}.ts`);
        await read("src/f0.ts");
        await read("src/f24.ts");
        expect(asked).toHaveLength(25);
        // f1 went when f24 came: f0 was asked for again after it.
        await read("src/f0.ts");
        expect(asked).toHaveLength(25);
        await read("src/f1.ts");
        expect(asked).toHaveLength(26);
    });
});
