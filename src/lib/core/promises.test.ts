import { describe, expect, it } from "@jest/globals";
import { calls } from "../../test/suite.ts";
import { deferred, startOnce, startOncePerKey } from "./promises.ts";

describe("startOncePerKey", () => {
    it("starts each key once, with its first call's arguments, and shares its promise", async () => {
        const starts: string[] = [];
        const load = startOncePerKey(async (key: string, n: number) => (starts.push(`${key}${n}`), `${key}${n}`));
        expect(await Promise.all([load("a", 1), load("a", 2), load("b", 3)])).toEqual(["a1", "a1", "b3"]);
        expect(await load("a", 4)).toBe("a1");
        expect(starts).toEqual(["a1", "b3"]);
    });

    it("drops a key whose start failed, so its next call starts again, and keeps the others", async () => {
        const starts: string[] = [];
        const load = startOncePerKey(async (key: string) => {
            starts.push(key);
            if (key === "bad" && starts.filter((k) => k === "bad").length === 1) throw new Error("offline");
            return key;
        });
        expect(await load("good")).toBe("good");
        await expect(load("bad")).rejects.toThrow("offline");
        expect(await load("bad")).toBe("bad");
        expect(await load("good")).toBe("good");
        expect(starts).toEqual(["good", "bad", "bad"]);
    });

    it("fails every call made while the failed start ran", async () => {
        const answered = deferred<void>();
        const start = calls(async (_: string): Promise<string> => {
            await answered.promise;
            throw new Error("offline");
        });
        const load = startOncePerKey(start);
        const first = load("a");
        const second = load("a");
        answered.resolve();
        await expect(first).rejects.toThrow("offline");
        await expect(second).rejects.toThrow("offline");
        expect(start.calls).toHaveLength(1);
    });
});

describe("startOnce", () => {
    it("starts once and shares the promise, its first arguments kept", async () => {
        const starts: number[] = [];
        const start = startOnce(async (n: number) => (starts.push(n), n));
        expect(await Promise.all([start(1), start(2)])).toEqual([1, 1]);
        expect(await start(3)).toBe(1);
        expect(starts).toEqual([1]);
    });

    it("starts again on the call after one that failed", async () => {
        const tries = calls(async (): Promise<number> => {
            if (tries.calls.length === 1) throw new Error("no runtime");
            return tries.calls.length;
        });
        const start = startOnce(tries);
        await expect(start()).rejects.toThrow("no runtime");
        expect(await start()).toBe(2);
        expect(await start()).toBe(2);
    });
});

describe("deferred", () => {
    it("settles its promise with the value handed to its resolve", async () => {
        const later = deferred<string>();
        later.resolve("done");
        expect(await later.promise).toBe("done");
    });
});
