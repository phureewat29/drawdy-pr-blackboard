import { describe, expect, it, jest } from "@jest/globals";
import type { DriverCommandIssuer } from "@drawdy/driver-protocol";
import { err, ok } from "../../lib/core/result.ts";
import { fakeHost } from "../../test/fake-host.ts";
import { createDdp } from "./ddp.ts";

describe("Drawdy's command channel", () => {
    it("gives a command's value, or Drawdy's refusal by its protocol error, the command named in its words", async () => {
        const host = fakeHost();
        expect(await host.ddp.call({ type: "command:dom:window-size" })).toEqual(ok({ width: 1600, height: 1000 }));
        host.refuse("command:dom:window-size");
        expect(await host.ddp.call({ type: "command:dom:window-size" })).toEqual(err({ kind: "refused", command: "command:dom:window-size", type: "unauthorized", message: "Permission denied" }));
        expect(await host.ddp.tryCall({ type: "command:dom:window-size" })).toBeNull();
    });

    it("logs each refusal `tryCall` drops, once", async () => {
        const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        const host = fakeHost();
        expect(await host.ddp.tryCall({ type: "command:dom:window-size" })).toEqual({ width: 1600, height: 1000 });
        expect(warn).not.toHaveBeenCalled();
        host.refuse("command:dom:window-size");
        await host.ddp.tryCall({ type: "command:dom:window-size" });
        expect(warn.mock.calls).toEqual([["[pr-blackboard] Drawdy refused a command", { kind: "refused", command: "command:dom:window-size", type: "unauthorized", message: "Permission denied" }]]);
        warn.mockRestore();
    });

    it("reads a host that throws as a runtime refusal", async () => {
        const throwing: DriverCommandIssuer = async () => Promise.reject(new Error("the host broke"));
        const ddp = createDdp(throwing, "test");
        expect(await ddp.call({ type: "command:dom:window-size" })).toEqual(err({ kind: "refused", command: "command:dom:window-size", type: "runtime", message: "the host broke" }));
        expect(await ddp.tryCall({ type: "command:dom:window-size" })).toBeNull();
    });
});
