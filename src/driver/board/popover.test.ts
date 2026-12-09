import { describe, expect, it, jest } from "@jest/globals";
import { err } from "../../lib/core/result.ts";
import { fakeHost } from "../../test/fake-host.ts";
import { createPopover, type PopoverContent } from "./popover.ts";

const PAGE: PopoverContent = { html: "<p>compose()</p>", height: () => 300, pin: "p1" };

describe("View file's pane", () => {
    it("opens nothing, and says Drawdy refused, when it may not read the camera", async () => {
        const host = fakeHost();
        host.refuse("command:camera:get-info");
        const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        const popover = createPopover({ ddp: host.ddp, theme: () => "dark" });
        expect(await popover.open({ x: 0, y: 0, width: 400, height: 300 }, PAGE)).toEqual(
            err({ kind: "refused", command: "command:camera:get-info", type: "unauthorized", message: "Permission denied" })
        );
        expect([host.calls.some((c) => c.type === "command:dom:upsert-floating-element"), popover.shown()]).toEqual([false, null]);
        warn.mockRestore();
    });
});
