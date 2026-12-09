import { describe, expect, it } from "@jest/globals";
import { present } from "../../test/result.ts";
import { readsLeft, watchQuota } from "./quota.ts";

describe("GitHub's hourly count", () => {
    it("comes from the REST API's answers only: GraphQL counts against a limit of its own", async () => {
        // Each answer's count, by the start of its URL; only the first is the hourly REST quota.
        const counts: [string, string, string][] = [
            ["https://api.github.com/repos/", "4990", "5000"],
            ["https://api.github.com/graphql", "4999", "5000"],
            ["https://raw.githubusercontent.com/", "1", "1"],
        ];
        const net = watchQuota(async (url) => {
            const [, left, limit] = present(counts.find(([start]) => url.startsWith(start)));
            return new Response("{}", { headers: { "x-ratelimit-remaining": left, "x-ratelimit-limit": limit } });
        });
        await net.fetch("https://api.github.com/repos/a/b/pulls/1");
        await net.fetch("https://api.github.com/graphql", { method: "POST", body: "{}" });
        await net.fetch("https://raw.githubusercontent.com/a/b/h/x.ts");
        expect(net.quota()).toMatchObject({ left: 4990, limit: 5000 });
    });
});

describe("the requests a private PR's files may take", () => {
    it("are what the token has left this hour, less 20 kept, and none when it has fewer; unknown before any answer", () => {
        expect([5000, 58, 12].map((left) => readsLeft({ left, limit: 5000, resetAt: 0 }))).toEqual([4980, 38, 0]);
        expect(readsLeft(null)).toBeNull();
    });
});
