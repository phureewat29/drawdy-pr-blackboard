import { describe, expect, it } from "@jest/globals";
import { createGithub, type Fetch } from "../../lib/github/github.ts";
import { fakeFetch } from "../../test/fake-fetch.ts";
import { fakeHost, keptStorage } from "../../test/fake-host.ts";
import { connectSource } from "../../test/parser.ts";
import { errorOf, valueOf } from "../../test/result.ts";
import { createParser } from "../parser/parser.ts";
import type { Progress } from "../report/progress.ts";
import { createReviews } from "./reviews.ts";
import { createStorage } from "../host/storage.ts";

const HONO = { owner: "honojs", name: "hono", number: 5513 };

/**
 * A reader of hono#5513 over a fake GitHub and jsDelivr whose answers `answer` can change, with a kv-storage that keeps
 * what it is given.
 */
const setup = () => {
    const net = fakeFetch("hono-5513.json");
    const answering: { fetch: Fetch } = { fetch: net.fetch };
    const fetch: Fetch = (url, init) => answering.fetch(url, init);
    const kept = new Map<string, unknown>();
    const host = fakeHost(undefined, keptStorage(kept));
    const storage = createStorage(host.ddp);
    const reviews = createReviews({ github: createGithub(fetch), store: storage, parser: createParser({ storage, fetch, github: createGithub(fetch), connect: connectSource }) });
    const steps: string[] = [];
    const progress: Progress = {
        step: (step, state, words) => void steps.push(`${step} ${state}${words?.count ? ` ${words.count.join(" / ")}` : ""}${state === "done" && words?.note ? ` · ${words.note}` : ""}`),
        chosen: (paths, left) => void steps.push(`chosen ${paths.length} ${left}`),
        read: (path, state) => void steps.push(`read ${path} ${state}`),
        pr: (info) => void (info.private && steps.push("private")),
        followed: () => undefined,
        parser: (language, state) => void steps.push(`parser ${language} ${state}`),
    };
    const hosts = (from = 0) => net.requests.slice(from).map((url) => new URL(url).host);
    return { reviews, kept, steps, progress, requests: net.requests, hosts, answer: (f: Fetch) => (answering.fetch = f), net };
};

describe("a PR's review", () => {
    it("cold: two GitHub requests, one jsDelivr request per parser file, the download beside the reads, each changed file in reading order, and the board's plan", async () => {
        const { reviews, steps, progress, hosts } = setup();
        const { review, plan } = await valueOf(reviews.load(HONO, progress));
        expect(review.links).toHaveLength(10);
        expect(plan?.order).toEqual(review.order);
        expect(hosts().filter((h) => h === "api.github.com")).toHaveLength(2);
        expect(hosts().filter((h) => h === "cdn.jsdelivr.net")).toHaveLength(2);
        // The four changed files are read whole, code before tests, none left out by the read limits.
        const reads = ["read src/compose.ts done", "read src/hono-base.ts done", "read src/compose.test.ts done", "read src/hono.test.ts done"];
        expect(steps.filter((s) => !s.startsWith("parser"))).toEqual(["pr active", "pr done", "chosen 4 0", ...reads, "link done"]);
        // One row for TypeScript, under way before the first file is parsed and done once its two files are.
        expect(steps.filter((s) => s.startsWith("parser"))).toEqual(["parser TypeScript active", "parser TypeScript done"]);
        expect(steps.indexOf("parser TypeScript active")).toBeLessThan(steps.indexOf(reads[0]));
    });

    it("counts a big PR's GitHub requests on its step as the file list's pages come", async () => {
        const { reviews, steps, progress, answer, net } = setup();
        // GitHub says 250 files: three pages of the file list, the last two empty here.
        answer(async (url) => (url.endsWith("/pulls/5513") ? new Response(JSON.stringify({ ...JSON.parse(await (await net.fetch(url)).text()), changed_files: 250 })) : net.fetch(url)));
        await reviews.load(HONO, progress);
        expect(steps.filter((s) => s.startsWith("pr"))).toEqual(["pr active", "pr active 1 / 4", "pr active 2 / 4", "pr active 3 / 4", "pr active 4 / 4", "pr done · 4 GitHub requests"]);
    });

    it("warm: the stored review for one GitHub request, nothing from jsDelivr, no plan made; fresh: GitHub read again, the same review built", async () => {
        const { reviews, progress, requests, hosts } = setup();
        const first = await valueOf(reviews.load(HONO, progress));
        const warm = requests.length;
        const again = await valueOf(reviews.load(HONO, progress));
        expect(again.review.links).toEqual(first.review.links);
        expect(again.plan).toBeNull();
        expect(hosts(warm)).toEqual(["api.github.com"]);
        const fresh = requests.length;
        const rebuilt = await valueOf(reviews.load(HONO, progress, true));
        expect(hosts(fresh).filter((h) => h === "api.github.com")).toHaveLength(2);
        expect(hosts(fresh)).toContain("raw.githubusercontent.com");
        expect(rebuilt.review).toEqual(first.review);
        expect(rebuilt.plan).not.toBeNull();
    });

    it("reads GitHub again past a stored review of an older version, or one that isn't a stored review", async () => {
        const { reviews, progress, kept, requests, hosts } = setup();
        await valueOf(reviews.load(HONO, progress));
        const key = "review:honojs/hono#5513";
        const stored = kept.get(key);
        if (typeof stored !== "object" || stored === null) throw new Error("no review was stored");
        for (const copy of [{ ...stored, version: 0 }, { ...stored, sha: 7 }, { ...stored, review: "a review" }, "a review"]) {
            kept.set(key, copy);
            const from = requests.length;
            const { plan } = await valueOf(reviews.load(HONO, progress));
            // The PR and its file list, and the board planned anew.
            expect([hosts(from).filter((h) => h === "api.github.com").length, plan !== null]).toEqual([2, true]);
        }
        // 30 s, past jest's 5: five reads, each parsing the PR anew.
    }, 30_000);

    it("at a pinned board's commit: the stored review, else GitHub's, and why not in words when the PR has new commits since", async () => {
        const { reviews, progress, requests } = setup();
        const { review } = await valueOf(reviews.load(HONO, progress));
        const from = requests.length;
        expect(await valueOf(reviews.at("honojs/hono#5513", review.pr.headSha, progress))).toEqual(review);
        expect(requests.length).toBe(from);
        expect(await errorOf(reviews.at("honojs/hono#5513", "0".repeat(40), progress))).toEqual({
            kind: "in-words",
            message: "honojs/hono#5513 has new commits since it was laid out here. Open it again to lay out the latest version.",
            title: "New commits",
        });
        expect(await errorOf(reviews.at("not a PR", review.pr.headSha, progress))).toEqual({ kind: "in-words", message: "PR Blackboard can't tell which PR not a PR is." });
    });

    it("a retry after the parser failed reuses the PR already read, but a fresh read doesn't", async () => {
        const { reviews, progress, kept, answer, net, requests, hosts } = setup();
        answer(async (url) => (url.startsWith("https://cdn.jsdelivr.net/") ? new Response("", { status: 503 }) : net.fetch(url)));
        const failed = { kind: "in-words", message: "Couldn't download the TypeScript parser from cdn.jsdelivr.net. Try again." };
        expect(await errorOf(reviews.load(HONO, progress))).toEqual(failed);
        expect([...kept.keys()]).toEqual([]);
        expect(await errorOf(reviews.load(HONO, progress))).toEqual(failed);
        answer(net.fetch);
        const retry = requests.length;
        await reviews.load(HONO, progress);
        expect(hosts(retry).filter((h) => h === "api.github.com")).toEqual([]);
        const fresh = requests.length;
        await reviews.load(HONO, progress, true);
        expect(hosts(fresh).filter((h) => h === "api.github.com")).toHaveLength(2);
    });
});
