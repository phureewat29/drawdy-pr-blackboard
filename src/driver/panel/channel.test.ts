import { describe, expect, it, jest } from "@jest/globals";
import { err } from "../../lib/core/result.ts";
import { fakeHost } from "../../test/fake-host.ts";
import { createChannel } from "./channel.ts";

describe("the panel's channel", () => {
    it("passes on only what the panel can ask for", () => {
        const host = fakeHost(undefined, { "command:webview:post-message": () => ({ posted: true }) });
        const channel = createChannel({ ddp: host.ddp, styling: () => host.styling });
        const got: unknown[] = [];
        channel.subscribe((message) => void got.push(message));
        const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        const asks = [
            ...["ready", "next", "previous", "overview", "description", "view-file", "close", "rebuild", "clear", "token", "back", "reload", "remove-token"].map((type) => ({ type })),
            { type: "open", url: "x" },
            { type: "repo", owner: "acme", name: "billing" },
            ...["repos", "open", "closed"].map((list) => ({ type: "more", list })),
            { type: "follow", link: "x" },
            { type: "save-token", token: "x" },
        ];
        const refused = [{ type: "unknown" }, { type: "open" }, { type: "start" }, { type: "repo", owner: "acme" }, { type: "more", list: "files" }, "ready", null];
        [...asks, ...refused].forEach((message) => channel.receive(message));
        expect(got).toEqual(asks);
        expect(warn).toHaveBeenCalledTimes(refused.length);
        warn.mockRestore();
    });

    it("fails an open as what went wrong when the panel never starts, and logs it once", async () => {
        jest.useFakeTimers();
        const host = fakeHost(undefined, { "command:webview:create": () => ({ created: true }) });
        const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
        const opening = createChannel({ ddp: host.ddp, styling: () => host.styling }).open();
        await jest.advanceTimersByTimeAsync(20_001);
        expect(await opening).toEqual(err({ kind: "unexpected", message: "The PR Blackboard panel did not start" }));
        expect(log).toHaveBeenCalledTimes(1);
        log.mockRestore();
        jest.useRealTimers();
    });
});
