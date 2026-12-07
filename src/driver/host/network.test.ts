import { describe, expect, it } from "@jest/globals";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fetchGithubOrJsdelivr, NETWORK } from "./network.ts";

describe("the network", () => {
    it("declares in manifest.json exactly the prefixes it requests, so Drawdy's limit and its own agree", () => {
        const manifest: unknown = JSON.parse(readFileSync(join(import.meta.dirname, "../../../manifest.json"), "utf8"));
        expect(manifest).toMatchObject({ network: NETWORK });
    });

    it("refuses any other URL before it reaches fetch", async () => {
        await expect(fetchGithubOrJsdelivr("https://example.com/x", {})).rejects.toThrow("not https://example.com/x");
    });
});
