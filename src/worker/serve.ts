/**
 * The parser worker: reads, parses and links a PR into its review and its board's plan. It makes no request: it asks
 * the driver for each file it reads and for the parser's files, which only the driver can keep and check.
 */

import type { PrInfo } from "../lib/github/github.ts";
import { grammarOf } from "../lib/registry/language.ts";
import { linkerOfGrammar, parseFile, parseInputOf } from "../lib/pipeline/linking.ts";
import { analyse } from "../lib/pipeline/analyse.ts";
import { startOnce, startOncePerKey } from "../lib/core/promises.ts";
import { compact } from "../lib/board/review.ts";
import { err, ok, resultOf } from "../lib/core/result.ts";
import { changedSources, usable, type Parse, type ParserUnavailable, type Read } from "../lib/pipeline/sources.ts";
import { createSyntax, type Syntax } from "../lib/engine/syntax.ts";
import { messageOf } from "../lib/core/text.ts";
import { getOrThrow } from "../lib/core/maps.ts";
import { attempt, isNotNil, range, takeWhile, uniq } from "../vendor/es-toolkit.ts";
import type { FromWorker, ParserFile, ReadOutcome, ToWorker } from "./protocol.ts";

/** A changed file's read that ends its part: not found, or too long to parse; null when its parse goes on. */
const endOf = (text: string | null): ReadOutcome | null => {
    if (text === null) return "missing";
    return usable(text) ? null : "long";
};

/** The changed files, by reading order, whose outcome can be told after the first `told`: those settled, up to the first still reading. */
const tellable = (outcomes: ReadonlyMap<number, ReadOutcome>, told: number, count: number): number[] => takeWhile(range(told, count), (i) => outcomes.has(i));

type Answer = Exclude<ToWorker, { type: "analyse" }>;

const UNAVAILABLE: ParserUnavailable = { kind: "parser-unavailable" };

/** Tree-sitter refusing the runtime or a grammar, said here; when the driver had no file, it says why itself. */
const said = (thrown: unknown): Promise<never> => {
    console.error("[pr-blackboard] the parser won't run", thrown);
    return Promise.reject(thrown);
};

/** `start` starts tree-sitter from the runtime's bytes; the tests stand in a failing one. */
export const serve = (post: (message: FromWorker) => void, start: (runtime: Uint8Array) => Promise<Syntax> = (runtime) => createSyntax(runtime, grammarOf)): ((message: ToWorker) => void) => {
    const asks = { made: 0, waiting: new Map<number, (answer: Answer) => void>() };
    const fileOf = (name: ParserFile): Promise<Uint8Array> =>
        new Promise((resolve, reject) => {
            const ask = asks.made++;
            asks.waiting.set(ask, (answer) => (answer.type === "file" && answer.bytes ? resolve(answer.bytes) : reject(new Error(`No ${name} file`))));
            post({ type: "file", ask, name });
        });
    const raw = (id: number, pr: PrInfo, path: string): Promise<string | null> =>
        new Promise((resolve, reject) => {
            const ask = asks.made++;
            asks.waiting.set(ask, (answer) => (answer.type === "raw" && !answer.failed ? resolve(answer.text) : reject(new Error(`Couldn't read ${path}`))));
            post({ type: "raw", id, ask, fullName: pr.headRepo, sha: pr.headSha, path, private: pr.private });
        });

    // A load that rejects is forgotten, so the next open tries again.
    const syntax = startOnce(() => fileOf("runtime").then((bytes) => start(bytes).catch(said)));
    const added = startOncePerKey((grammar: string, s: Syntax) => fileOf(grammar).then((bytes) => s.add(grammar, bytes, linkerOfGrammar(grammar)).catch(said)));
    const load = async (grammar: string): Promise<Syntax> => {
        const s = await syntax();
        await added(grammar, s);
        return s;
    };

    const parse: Parse = async (path, text) => {
        const grammar = parseInputOf(path, text)?.grammar;
        if (!grammar) return ok(null);
        const loaded = await resultOf(() => load(grammar));
        if (!loaded.ok) return err(UNAVAILABLE);
        const [failed, facts] = attempt(() => parseFile(loaded.value, path, text));
        // One file the parser can't read falls back to the line patterns.
        if (failed) console.warn(`[pr-blackboard] couldn't parse ${path}`, failed);
        return ok(facts ?? null);
    };

    /** Tells the driver as each changed file is read and parsed, in reading order, and how many other files have been read. */
    const reporting = (id: number, changed: readonly string[], read: Read): { read: Read; parse: Parse } => {
        const order = new Map(changed.map((path, i) => [path, i]));
        const progress = { outcomes: new Map<number, ReadOutcome>(), told: 0, others: 0 };
        const settle = (path: string, state: ReadOutcome) => {
            const i = order.get(path);
            if (i === undefined || progress.outcomes.has(i)) return;
            progress.outcomes.set(i, state);
            const now = tellable(progress.outcomes, progress.told, changed.length);
            now.forEach((k) => post({ type: "read", id, path: changed[k], state: getOrThrow(progress.outcomes, k) }));
            progress.told += now.length;
        };
        return {
            read: async (path) => {
                const text = await read(path);
                const ended = endOf(text);
                if (order.has(path) && ended) settle(path, ended);
                if (!order.has(path) && text !== null) post({ type: "followed", id, files: ++progress.others });
                return text;
            },
            parse: async (path, text) => {
                const parsed = await parse(path, text);
                if (parsed.ok) settle(path, "done");
                return parsed;
            },
        };
    };

    const run = async ({ id, pr, files, reads }: Extract<ToWorker, { type: "analyse" }>) => {
        const budget = reads ?? Infinity;
        const { read, left, short } = changedSources(files, budget);
        const changed = read.map((f) => f.path);
        post({ type: "load", id, grammars: uniq(changed.map(grammarOf).filter(isNotNil)) });
        post({ type: "chosen", id, paths: changed, left, short });
        const reporter = reporting(id, changed, (path) => raw(id, pr, path));
        const built = await analyse(pr, files, reporter.read, reporter.parse, budget);
        if (!built.ok) return post({ type: "parser-failed", id });
        const { review, plan } = built.value;
        post({ type: "done", id, review: compact(review), plan });
    };

    /** A bug: the open fails with its message. */
    const fail = (id: number, thrown: unknown) => {
        console.error("[pr-blackboard] couldn't read this PR", thrown);
        post({ type: "failed", id, message: messageOf(thrown) });
    };

    return (message) => {
        if (message.type === "analyse") return void run(message).catch((thrown: unknown) => fail(message.id, thrown));
        asks.waiting.get(message.ask)?.(message);
        asks.waiting.delete(message.ask);
    };
};
