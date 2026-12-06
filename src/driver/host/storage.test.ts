import { describe, expect, it, jest } from "@jest/globals";
import { fakeHost, keptStorage } from "../../test/fake-host.ts";
import { createStorage } from "./storage.ts";

describe("this device's storage", () => {
    it("keeps nothing and reads nothing without the storage permission, and logs no refusal", async () => {
        const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        const host = fakeHost(undefined, keptStorage());
        host.refuse("command:kv-storage:get", "command:kv-storage:set", "command:kv-storage:delete");
        const storage = createStorage(host.ddp);
        await storage.noteToken({ login: "mira" });
        expect(await storage.tokenNote()).toBeNull();
        await storage.noteToken(null);
        expect(warn).not.toHaveBeenCalled();
        warn.mockRestore();
    });
});
