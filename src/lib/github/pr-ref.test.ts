import { describe, expect, it } from "@jest/globals";
import { parsePrUrl, parseRepoUrl, prKey, sameRepo } from "./pr-ref.ts";

describe("parsePrUrl", () => {
    it.each([
        ["https://github.com/honojs/hono/pull/5513", 5513],
        ["github.com/honojs/hono/pull/5513/files", 5513],
        ["https://github.com/honojs/hono/pull/5513#discussion_r1", 5513],
        ["  http://www.github.com/honojs/hono/pull/7?w=1 ", 7],
        ["honojs/hono#12", 12],
    ])("reads %s", (text, number) => {
        expect(parsePrUrl(text)).toEqual({ owner: "honojs", name: "hono", number });
    });

    it.each(["https://github.com/honojs/hono/issues/1", "https://gitlab.com/a/b/pull/1", "hono#1", "https://github.com/a/b/pull/0", ""])("rejects %s", (text) => {
        expect(parsePrUrl(text)).toBeNull();
    });

    it("files PRs under one key whatever the case, which reads back as the PR", () => {
        expect(prKey({ owner: "HonoJS", name: "Hono", number: 1 })).toBe("honojs/hono#1");
        expect(parsePrUrl(prKey({ owner: "HonoJS", name: "Hono", number: 1 }))).toEqual({ owner: "honojs", name: "hono", number: 1 });
    });
});

describe("parseRepoUrl", () => {
    it.each([
        "acme/billing",
        "github.com/acme/billing",
        "https://www.github.com/acme/billing/",
        " https://github.com/acme/billing.git ",
        "https://github.com/acme/billing/pulls",
        "https://github.com/acme/billing/tree/main/src/app.ts",
        "https://github.com/acme/billing/issues/12",
        "https://github.com/acme/billing?tab=readme-ov-file",
        "https://github.com/acme/billing#readme",
        "git@github.com:acme/billing.git",
        "ssh://git@github.com/acme/billing.git",
    ])("reads %s", (text) => {
        expect(parseRepoUrl(text)).toEqual({ owner: "acme", name: "billing" });
    });

    it("keeps GitHub's case", () => {
        expect(parseRepoUrl("https://github.com/NorthwindHQ/Ledger-App/pulls")).toEqual({ owner: "NorthwindHQ", name: "Ledger-App" });
    });

    it.each(["acme", "acme/billing/pulls", "https://gitlab.com/acme/billing", "acme/billing#12", "github.com/acme", "https://github.com/orgs/acme/repositories", "https://github.com/settings/tokens", "acme/.git", ""])(
        "rejects %s",
        (text) => {
            expect(parseRepoUrl(text)).toBeNull();
        }
    );
});

describe("sameRepo", () => {
    it("matches names whatever the case, as GitHub does", () => {
        expect(sameRepo({ owner: "NorthwindHQ", name: "ledger" }, "northwindhq", "Ledger")).toBe(true);
        expect(sameRepo({ owner: "NorthwindHQ", name: "ledger" }, "northwindhq", "billing")).toBe(false);
    });
});
