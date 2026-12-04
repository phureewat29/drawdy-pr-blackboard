import { describe, expect, it } from "@jest/globals";
import { resultOf } from "./result.ts";

describe("resultOf", () => {
    it("gives a resolved value as ok", async () => {
        expect(await resultOf(async () => 7)).toEqual({ ok: true, value: 7 });
    });

    it("gives what a rejection or a throw carried as the error", async () => {
        const broken = new Error("down");
        expect(await resultOf(() => Promise.reject(broken))).toEqual({ ok: false, error: broken });
        expect(await resultOf((): Promise<number> => { throw broken; })).toEqual({ ok: false, error: broken });
    });

    it("starts the call at once, as a direct call does", () => {
        const started: string[] = [];
        void resultOf(async () => started.push("run"));
        started.push("after");
        expect(started).toEqual(["run", "after"]);
    });
});
