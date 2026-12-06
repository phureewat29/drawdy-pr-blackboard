import { describe, expect, it, jest } from "@jest/globals";
import { err, ok } from "../../lib/core/result.ts";
import { logShown, settle } from "./failure.ts";

describe("an action's edge", () => {
    it("passes on what the action comes to, and turns a bug it throws into what went wrong, logged once with its stack", async () => {
        const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
        expect(await settle(async () => ok(3))).toEqual(ok(3));
        expect(await settle(async () => err({ kind: "network" }))).toEqual(err({ kind: "network" }));
        expect(log).not.toHaveBeenCalled();
        const bug = new TypeError("x is undefined");
        expect(await settle(async () => Promise.reject(bug))).toEqual(err({ kind: "unexpected", message: "x is undefined" }));
        expect(log.mock.calls).toEqual([["[pr-blackboard]", bug]]);
        log.mockRestore();
    });

    it("logs each failure the reader is shown once: a bug only where it was caught, with its stack", async () => {
        const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
        const bug = new TypeError("x is undefined");
        const settled = await settle(async () => Promise.reject(bug));
        if (!settled.ok) logShown(settled.error);
        logShown({ kind: "network" });
        expect(log.mock.calls).toEqual([
            ["[pr-blackboard]", bug],
            ["[pr-blackboard]", { kind: "network" }],
        ]);
        log.mockRestore();
    });
});
