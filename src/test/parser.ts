import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Connect } from "../driver/parser/worker-link.ts";
import { PACKS } from "../lib/registry/packs.ts";
import type { Facts } from "../lib/engine/pack.ts";
import { grammarOf } from "../lib/registry/language.ts";
import { linkerOfGrammar, parseFile } from "../lib/pipeline/linking.ts";
import { startOnce } from "../lib/core/promises.ts";
import { ok } from "../lib/core/result.ts";
import type { Parse } from "../lib/pipeline/sources.ts";
import { createSyntax, type Syntax } from "../lib/engine/syntax.ts";
import { serve } from "../worker/serve.ts";

const GRAMMARS = PACKS.flatMap((p) => p.grammars ?? []);

/** The pinned wasm files, from the exact-version devDependencies: the bytes the driver downloads. */
export const WASM: Record<string, string> = { runtime: "web-tree-sitter/web-tree-sitter.wasm", ...Object.fromEntries(GRAMMARS.map((g) => [g.name, `${g.package}/${g.file}`])) };

export const wasmBytes = (name: string): Uint8Array => new Uint8Array(readFileSync(join(import.meta.dirname, "../../node_modules", WASM[name])));

/** tree-sitter with every grammar loaded, once per process. */
export const testSyntax: () => Promise<Syntax> = startOnce(async () => {
    const s = await createSyntax(wasmBytes("runtime"), grammarOf);
    for (const g of GRAMMARS) await s.add(g.name, wasmBytes(g.name), linkerOfGrammar(g.name));
    return s;
});

/** A file's facts: null when no parser reads it. */
export const testFacts = async (path: string, text: string): Promise<Facts | null> => parseFile(await testSyntax(), path, text);

/** `testFacts` as a read's parse: the tests' parser always loads. */
export const testParse: Parse = async (path, text) => ok(await testFacts(path, text));

/**
 * The parser worker served from its source on this thread, `start` standing in for tree-sitter's when given, each
 * message copied and delivered later, as a worker's would be.
 */
export const connectSourceWith =
    (start?: (runtime: Uint8Array) => Promise<Syntax>): Connect =>
    (receive) => {
        const inWorker = serve((message) => {
            const copy = structuredClone(message);
            setTimeout(() => receive(copy));
        }, start);
        return ok({
            post: (message) => {
                const copy = structuredClone(message);
                setTimeout(() => inWorker(copy));
            },
        });
    };

/** The parser worker served from its source on this thread, in place of its script. */
export const connectSource: Connect = connectSourceWith();
