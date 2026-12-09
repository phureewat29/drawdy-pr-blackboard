import { describe, expect, it, jest } from "@jest/globals";
import { planBoard } from "../../lib/board/layout.ts";
import { fakeFetch, serveFetch } from "../../test/fake-fetch.ts";
import { fakeHost, keptStorage } from "../../test/fake-host.ts";
import { excalidrawFixture, honoFixture, reviewOf } from "../../test/fixture.ts";
import { nodeWorkers } from "../../test/node-worker.ts";
import { connectSource, connectSourceWith } from "../../test/parser.ts";
import { errorOf, valueOf } from "../../test/result.ts";
import { createGithub, type Fetch, type Github } from "../../lib/github/github.ts";
import { err, ok } from "../../lib/core/result.ts";
import { createParser, type ParserProgress } from "./parser.ts";
import { connectWorker, type Connect } from "./worker-link.ts";
import { quiet } from "../report/progress.ts";
import { createStorage } from "../host/storage.ts";

const storage = () => createStorage(fakeHost(undefined, keptStorage()).ddp);

const parserOver = (fetch: Fetch, connect?: Connect) => createParser({ storage: storage(), fetch, github: createGithub(fetch), connect });

/** A Map from any realm: a worker's answer is rebuilt in Node's, not the suite's. */
const isMap = (v: unknown): v is Map<unknown, unknown> => Object.prototype.toString.call(v) === "[object Map]";

const json = (value: unknown) => JSON.stringify(value, (_key, v: unknown) => (isMap(v) ? [...v] : v));

/** What the parser tells the loading view, each in words. */
const told = () => {
    const seen: string[] = [];
    const progress: ParserProgress = {
        parser: (language, state) => void seen.push(`${language} ${state}`),
        chosen: (paths, left) => void seen.push(`chosen ${paths.join(" ")} · ${left} left`),
        read: (path, state) => void seen.push(`${path} ${state}`),
        followed: (files) => void seen.push(`followed ${files}`),
    };
    return { seen, progress };
};

const jsdelivr = (requests: string[]) => requests.filter((url) => url.startsWith("https://cdn.jsdelivr.net/")).length;

/** Each parser starts tree-sitter and compiles its grammars afresh. */
const SLOW = 30_000;

describe("the parser", () => {
    it("reads, parses and links on the worker's side: the review the tests build, and its board's plan", async () => {
        const { pr, files } = honoFixture();
        const net = fakeFetch("hono-5513.json");
        const { seen, progress } = told();
        // The worker makes no request: the files it reads come through the parser's fetch, none through the global one.
        const realFetch = globalThis.fetch;
        const own: string[] = [];
        serveFetch(async (url: string) => (own.push(url), Promise.reject(new Error("a request of the worker's own"))));
        const built = await valueOf(
            parserOver(net.fetch, connectSource)
                .analyse(pr, files, progress)
                .finally(() => (globalThis.fetch = realFetch))
        );
        expect(own).toEqual([]);
        const raw = `https://raw.githubusercontent.com/${pr.headRepo}/${pr.headSha}/`;
        expect(net.requests).toEqual(expect.arrayContaining(["src/compose.ts", "src/hono-base.ts", "src/compose.test.ts", "src/hono.test.ts"].map((path) => raw + path)));
        const local = await reviewOf(honoFixture());
        expect(built.review.links).toEqual(local.links);
        expect(built.review.order).toEqual(local.order);
        expect(json(built.plan)).toEqual(json(planBoard(local)));
        // TypeScript's parser downloads beside the reads, once: under way before the first file is parsed, and done.
        const rows = seen.filter((s) => s.startsWith("TypeScript"));
        expect(rows).toEqual(["TypeScript active", "TypeScript done"]);
        expect(seen.indexOf("TypeScript active")).toBeLessThan(seen.indexOf("src/compose.ts done"));
        // The changed files it reads whole, none left out by the read limits, then each as it is read and parsed, in that order: code, then tests.
        expect(seen.filter((s) => s.startsWith("chosen"))).toEqual(["chosen src/compose.ts src/hono-base.ts src/compose.test.ts src/hono.test.ts · 0 left"]);
        expect(seen.filter((s) => s.endsWith(" done") && s.startsWith("src/"))).toEqual(["src/compose.ts done", "src/hono-base.ts done", "src/compose.test.ts done", "src/hono.test.ts done"]);
        expect(jsdelivr(net.requests)).toBe(2);
    }, SLOW);

    it("keeps only what the board and View file need: no diff of a file without a card", async () => {
        const { pr, files } = excalidrawFixture();
        const built = await valueOf(parserOver(fakeFetch("excalidraw-12237.json").fetch, connectSource).analyse(pr, files, quiet));
        const carded = new Set(built.review.pins.map((p) => p.path));
        expect(built.review.files.filter((f) => !carded.has(f.path)).every((f) => f.hunks.length === 0)).toBe(true);
        expect(built.review.files.filter((f) => carded.has(f.path)).every((f) => f.hunks.length > 0 || !f.hasPatch)).toBe(true);
    }, SLOW);

    it("fails in words when the parser's files can't be had, and then when the parser won't run", async () => {
        const { pr, files } = honoFixture();
        const net = fakeFetch("hono-5513.json");
        const down = async (url: string) => (url.startsWith("https://cdn.jsdelivr.net/") ? new Response("", { status: 503 }) : net.fetch(url));
        expect(await errorOf(parserOver(down, connectSource).analyse(pr, files, quiet))).toEqual({
            kind: "in-words",
            message: "Couldn't download the TypeScript parser from cdn.jsdelivr.net. Try again.",
        });
        const wontRun = connectSourceWith(async () => Promise.reject(new Error("CompileError")));
        expect(await errorOf(parserOver(net.fetch, wontRun).analyse(pr, files, quiet))).toEqual({
            kind: "in-words",
            message: "Couldn't parse this PR's TypeScript.",
            title: "Parser failed",
        });
    }, SLOW);

    it("runs its script in a worker, on a thread of its own, and builds the same board as its source", async () => {
        const { pr, files } = honoFixture();
        const workers = nodeWorkers();
        Object.assign(globalThis, { Worker: workers.Worker });
        // The driver's own worker, but without `close`: the link then keeps no 30 s idle timer to hold the run open, and `stop` ends the thread.
        const script: Connect = (receive, broken) => {
            const port = connectWorker(receive, broken);
            return port.ok ? ok({ post: port.value.post }) : port;
        };
        try {
            const built = await valueOf(parserOver(fakeFetch("hono-5513.json").fetch, script).analyse(pr, files, quiet));
            const source = await valueOf(parserOver(fakeFetch("hono-5513.json").fetch, connectSource).analyse(pr, files, quiet));
            expect(json(built)).toEqual(json(source));
        } finally {
            Reflect.deleteProperty(globalThis, "Worker");
            await workers.stop();
        }
    }, SLOW);

    it("starts a fresh worker when one breaks, and builds the same board", async () => {
        const { pr, files } = honoFixture();
        const workers = { started: 0 };
        const breaksFirst: Connect = (receive, broken) => {
            if (workers.started++ > 0) return connectSource(receive, broken);
            setTimeout(() => broken("the worker broke"));
            return ok({ post: () => undefined, close: () => undefined });
        };
        const built = await valueOf(parserOver(fakeFetch("hono-5513.json").fetch, breaksFirst).analyse(pr, files, quiet));
        const source = await valueOf(parserOver(fakeFetch("hono-5513.json").fetch, connectSource).analyse(pr, files, quiet));
        expect(workers.started).toBe(2);
        expect(json(built)).toEqual(json(source));
    }, SLOW);

    it("fails an open in words when its fresh worker breaks too, and starts no third; the next open starts afresh", async () => {
        const { pr, files } = honoFixture();
        const workers = { started: 0 };
        const breaks: Connect = (_receive, broken) => {
            workers.started++;
            setTimeout(() => broken("the worker broke"));
            return ok({ post: () => undefined, close: () => undefined });
        };
        const parser = parserOver(fakeFetch("hono-5513.json").fetch, breaks);
        const stopped = { kind: "in-words", message: "The parser stopped while reading this PR. Try again.", title: "Parser failed" };
        expect(await errorOf(parser.analyse(pr, files, quiet))).toEqual(stopped);
        expect(workers.started).toBe(2);
        expect(await errorOf(parser.analyse(pr, files, quiet))).toEqual(stopped);
        expect(workers.started).toBe(4);
    });

    it("fails an open as what went wrong when the worker fails on something other than the parser", async () => {
        const { pr, files } = honoFixture();
        const failing: Connect = (receive) =>
            ok({
                post: (message) => {
                    if (message.type === "analyse") setTimeout(() => receive({ type: "failed", id: message.id, message: "out of memory" }));
                },
            });
        expect(await errorOf(parserOver(fakeFetch("hono-5513.json").fetch, failing).analyse(pr, files, quiet))).toEqual({
            kind: "unexpected",
            message: "out of memory",
        });
    });

    it("answers a parser-file ask from an open that has ended, so the next open in that worker runs", async () => {
        const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        const { pr, files, raw } = honoFixture();
        const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
        // compose.ts, read first, answers late; hono-base.ts is refused at once, which ends the first open.
        const first = { open: true };
        const github: Pick<Github, "raw"> = {
            raw: async (_repo, _sha, path) => {
                if (first.open && path === "src/hono-base.ts") return err({ kind: "rate-limited", resetAt: null, token: "sent" });
                if (first.open && path === "src/compose.ts") await wait(200);
                return ok(raw.get(path) ?? null);
            },
        };
        const parser = createParser({ storage: storage(), fetch: fakeFetch("hono-5513.json").fetch, github, connect: connectSource });
        expect(await errorOf(parser.analyse(pr, files, quiet))).toMatchObject({ kind: "rate-limited" });
        // compose.ts lands after the open ended: its parse asks for the runtime while no open runs.
        await wait(500);
        first.open = false;
        const next = await Promise.race([parser.analyse(pr, files, quiet).then((built) => (built.ok ? "built" : "failed")), wait(5000).then(() => "still waiting")]);
        expect(next).toBe("built");
        warn.mockRestore();
    }, SLOW);

    it("fails in words where no worker can start", async () => {
        const { pr, files } = honoFixture();
        expect(typeof Worker).toBe("undefined");
        expect(await errorOf(parserOver(fakeFetch("hono-5513.json").fetch).analyse(pr, files, quiet))).toEqual({
            kind: "in-words",
            message: "PR Blackboard can't start its parser in this browser.",
            title: "Parser failed",
        });
    });

    it("tells each changed file in reading order, one not found and one too long to use as such, and counts the other files read", async () => {
        const { pr, files } = honoFixture();
        const net = fakeFetch("hono-5513.json");
        const raw = "https://raw.githubusercontent.com/honojs/hono/";
        const odd = async (url: string) => {
            if (url.startsWith(raw) && url.endsWith("/src/hono-base.ts")) return new Response("", { status: 404 });
            if (url.startsWith(raw) && url.endsWith("/src/compose.ts")) return new Response("x".repeat(400_001));
            return net.fetch(url);
        };
        const { seen, progress } = told();
        await parserOver(odd, connectSource).analyse(pr, files, progress);
        expect(seen.filter((s) => s.startsWith("src/"))).toEqual(["src/compose.ts long", "src/hono-base.ts missing", "src/compose.test.ts done", "src/hono.test.ts done"]);
        const followed = seen.filter((s) => s.startsWith("followed")).map((s) => Number(s.split(" ")[1]));
        expect(followed.length).toBeGreaterThan(0);
        expect(followed).toEqual(followed.map((_, i) => i + 1));
    }, SLOW);
});
