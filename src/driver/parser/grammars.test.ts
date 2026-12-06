import { describe, expect, it, jest } from "@jest/globals";
import { err, ok } from "../../lib/core/result.ts";
import { fakeFetch } from "../../test/fake-fetch.ts";
import { fakeHost, keptStorage } from "../../test/fake-host.ts";
import { sha256 } from "../../lib/core/sha256.ts";
import { wasmBytes } from "../../test/parser.ts";
import { inWords } from "../report/failure.ts";
import { createGrammars, languagesOf, PINS } from "./grammars.ts";
import { createStorage } from "../host/storage.ts";
import { calls } from "../../test/suite.ts";
import { noop } from "../../vendor/es-toolkit.ts";

const storage = () => {
    const kept = new Map<string, unknown>();
    return { host: fakeHost(undefined, keptStorage(kept)), kept };
};

const jsdelivr = (requests: string[]) => requests.filter((url) => url.startsWith("https://cdn.jsdelivr.net/"));

describe("the parser's files", () => {
    it("are pinned to exact versions on jsDelivr", () => {
        expect(Object.values(PINS).map((p) => p.url.replace("https://cdn.jsdelivr.net/npm/", ""))).toEqual([
            "web-tree-sitter@0.27.1/web-tree-sitter.wasm",
            "tree-sitter-typescript@0.23.2/tree-sitter-typescript.wasm",
            "tree-sitter-typescript@0.23.2/tree-sitter-tsx.wasm",
            "tree-sitter-javascript@0.25.0/tree-sitter-javascript.wasm",
            "tree-sitter-python@0.25.0/tree-sitter-python.wasm",
            "tree-sitter-go@0.25.0/tree-sitter-go.wasm",
            "tree-sitter-rust@0.24.0/tree-sitter-rust.wasm",
            "tree-sitter-java@0.23.5/tree-sitter-java.wasm",
            "tree-sitter-clojure-orchard@0.2.8/tree-sitter-clojure_orchard.wasm",
            "tree-sitter-elixir@0.3.5/tree-sitter-elixir.wasm",
            "@tree-sitter-grammars/tree-sitter-kotlin@1.1.0/tree-sitter-kotlin.wasm",
            "tree-sitter-php@0.24.2/tree-sitter-php.wasm",
            "tree-sitter-c-sharp@0.23.5/tree-sitter-c_sharp.wasm",
            "tree-sitter-c@0.24.1/tree-sitter-c.wasm",
            "tree-sitter-cpp@0.23.4/tree-sitter-cpp.wasm",
            "tree-sitter-scala@0.24.0/tree-sitter-scala.wasm",
            "tree-sitter-haskell@0.23.1/tree-sitter-haskell.wasm",
        ]);
    });

    it("download once each, saying so first, and are kept: the next session reads storage and makes no request", async () => {
        const { host, kept } = storage();
        const net = fakeFetch("hono-5513.json");
        const grammars = createGrammars({ storage: createStorage(host.ddp), fetch: net.fetch });
        const told = calls(noop);
        const runtime = await grammars.bytes("runtime", "TypeScript parser", told);
        await grammars.bytes("typescript", "TypeScript parser", told);
        expect([told.calls.length, jsdelivr(net.requests)]).toEqual([2, [PINS.runtime.url, PINS.typescript.url]]);
        expect([...kept.keys()]).toEqual(["wasm:runtime", "wasm:typescript"]);
        expect(kept.get("wasm:typescript")).toMatchObject({ sha256: PINS.typescript.sha256, blob: expect.any(Blob) });
        expect(runtime).toEqual(ok(wasmBytes("runtime")));
        // The same session loads nothing again.
        await grammars.bytes("typescript", "TypeScript parser", told);
        expect(told.calls).toHaveLength(2);
        // A new session, with no network at all.
        const offline = createGrammars({ storage: createStorage(host.ddp), fetch: async () => Promise.reject(new Error("offline")) });
        expect(await offline.bytes("typescript", "TypeScript parser", told)).toEqual(ok(wasmBytes("typescript")));
        expect(told.calls).toHaveLength(2);
    });

    it.each([
        ["an HTTP 503", () => new Response("", { status: 503 })],
        ["a file that isn't its pin", () => new Response(new Uint8Array([0, 97, 115, 109]))],
    ])("fail in words on %s, and keep nothing", async (_, broken) => {
        const { host, kept } = storage();
        const grammars = createGrammars({ storage: createStorage(host.ddp), fetch: async () => broken() });
        expect(await grammars.bytes("javascript", "TypeScript and JavaScript parsers", noop)).toEqual(err(inWords("Couldn't download the TypeScript and JavaScript parsers from cdn.jsdelivr.net. Try again.")));
        expect(kept.size).toBe(0);
    });

    it("are tried again next time after a failed download", async () => {
        const { host } = storage();
        const cdn = { down: true };
        const net = fakeFetch("hono-5513.json");
        const grammars = createGrammars({ storage: createStorage(host.ddp), fetch: async (url) => (cdn.down ? new Response("", { status: 503 }) : net.fetch(url)) });
        expect(await grammars.bytes("runtime", "TypeScript parser", noop)).toEqual(err(inWords("Couldn't download the TypeScript parser from cdn.jsdelivr.net. Try again.")));
        cdn.down = false;
        expect(await grammars.bytes("runtime", "TypeScript parser", noop)).toEqual(ok(wasmBytes("runtime")));
    });

    it("fail as a failed download when a download breaks off, log why, keep nothing, and are tried again next time", async () => {
        const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        const { host, kept } = storage();
        const cdn = { cut: true };
        const net = fakeFetch("hono-5513.json");
        const breaking = new ReadableStream({ start: (stream) => stream.error(new Error("connection reset")) });
        const grammars = createGrammars({ storage: createStorage(host.ddp), fetch: async (url) => (cdn.cut ? new Response(breaking) : net.fetch(url)) });
        expect(await grammars.bytes("runtime", "TypeScript parser", () => undefined)).toEqual(err(inWords("Couldn't download the TypeScript parser from cdn.jsdelivr.net. Try again.")));
        expect([kept.size, warn.mock.calls]).toEqual([0, [[`[pr-blackboard] ${PINS.runtime.url}: connection reset`]]]);
        warn.mockRestore();
        cdn.cut = false;
        expect(await grammars.bytes("runtime", "TypeScript parser", noop)).toEqual(ok(wasmBytes("runtime")));
    });

    it("download again when storage holds a copy that isn't the pin", async () => {
        const { host, kept } = storage();
        kept.set("wasm:runtime", { sha256: PINS.runtime.sha256, blob: new Blob([new Uint8Array([1, 2, 3])]) });
        const net = fakeFetch("hono-5513.json");
        await createGrammars({ storage: createStorage(host.ddp), fetch: net.fetch }).bytes("runtime", "JavaScript parser", () => undefined);
        expect(jsdelivr(net.requests)).toEqual([PINS.runtime.url]);
    });

    it("name the language in the reader's words", () => {
        expect([languagesOf(["typescript"]), languagesOf(["tsx", "javascript"]), languagesOf(["javascript"]), languagesOf(["rust", "python", "go"]), languagesOf(["go"]), languagesOf(["java"]), languagesOf(["java", "typescript"])]).toEqual([
            { parser: "TypeScript parser", code: "TypeScript" },
            { parser: "TypeScript and JavaScript parsers", code: "code" },
            { parser: "JavaScript parser", code: "JavaScript" },
            { parser: "Python, Go and Rust parsers", code: "code" },
            { parser: "Go parser", code: "Go" },
            { parser: "Java parser", code: "Java" },
            { parser: "TypeScript and Java parsers", code: "code" },
        ]);
    });
});

describe("the parser's pins", () => {
    it("hash each pinned devDependency's wasm to its pin, so the bytes tested are the bytes shipped", () => {
        expect(Object.keys(PINS).map((name) => [name, sha256(wasmBytes(name))])).toEqual(Object.entries(PINS).map(([name, pin]) => [name, pin.sha256]));
    });
});
