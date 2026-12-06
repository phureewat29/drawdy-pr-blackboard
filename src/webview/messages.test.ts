import { describe, expect, it } from "@jest/globals";
import { driverMessage, examplesOf } from "./messages.ts";

const EXAMPLE = { url: "https://github.com/acme/billing/pull/482", shortRef: "acme/billing#482", title: [{ text: "Retry failed invoices", code: false }], colour: "#3A6AFF" };

describe("what reaches the panel", () => {
    it("reads the examples its page carries, leaving out any that aren't one", () => {
        expect(examplesOf(JSON.stringify([EXAMPLE, { ...EXAMPLE, title: "Retry failed invoices" }, null]))).toEqual([EXAMPLE]);
        expect([examplesOf("{}"), examplesOf("not json"), examplesOf(null)]).toEqual([[], [], []]);
    });

    it("takes the driver's theme and views, and nothing else", () => {
        const view = { phase: "start" };
        expect([driverMessage({ type: "theme", css: "--dd-accent: lime;" }), driverMessage({ type: "view", view })]).toEqual([
            { type: "theme", css: "--dd-accent: lime;" },
            { type: "view", view },
        ]);
        expect([driverMessage(null), driverMessage("view"), driverMessage({ type: "theme" }), driverMessage({ type: "view", view: { phase: "elsewhere" } })]).toEqual([null, null, null, null]);
    });
});
