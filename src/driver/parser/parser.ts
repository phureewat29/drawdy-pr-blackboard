/**
 * Reading, parsing and linking a PR in a worker of PR Blackboard's own (`worker-link.ts`), so a big PR stalls no other
 * extension on Drawdy's shared driver worker.
 */

import type { Fetch, Github, GithubFailure, PrFile, PrInfo } from "../../lib/github/github.ts";
import type { Built } from "../../lib/board/review/build.ts";
import { err, ok, type Result } from "../../lib/core/result.ts";
import { noop } from "../../vendor/es-toolkit.ts";
import type { FromWorker, ParserFile, ToWorker } from "../../worker/protocol.ts";
import { inWords, type Failure } from "../report/failure.ts";
import { createGrammars, languagesOf } from "./grammars.ts";
import { openFiles, type OpenFiles } from "./parser-files.ts";
import type { Progress } from "../report/progress.ts";
import { deferred, serial } from "../../lib/core/promises.ts";
import type { Storage } from "../host/storage.ts";
import { connectWorker, createWorkerLink, type Connect, type Port } from "./worker-link.ts";
import { PARSER_FAILED } from "../report/words.ts";

export type ParserProgress = Pick<Progress, "parser" | "chosen" | "read" | "followed">;

export type Parser = {
    /** Fails on GitHub's refusal of a file, or the parser's failure. */
    /** `reads` caps the requests a private PR's files may take, null for a public PR. */
    analyse: (pr: PrInfo, files: readonly PrFile[], progress: ParserProgress, reads?: number | null) => Promise<Result<Built, Failure>>;
};

type Analysis = {
    request: Extract<ToWorker, { type: "analyse" }>;
    progress: ParserProgress;
    files: OpenFiles;
    /** A worker broke during this open, so it runs in a fresh one. */
    restarted: boolean;
    done: (built: Result<Built, Failure>) => void;
};

/** Every read is answered. One GitHub refuses fails its open at once, and the open's later reads aren't sent. */
const createReads = (github: Pick<Github, "raw">) => {
    const refused = new Set<number>();
    return (to: Port, message: Extract<FromWorker, { type: "raw" }>, refuse: (failure: GithubFailure) => void) => {
        const unread = () => to.post({ type: "raw", ask: message.ask, text: null, failed: true });
        if (refused.has(message.id)) return unread();
        void github.raw(message.fullName, message.sha, message.path, message.private).then((read) => {
            if (read.ok) return to.post({ type: "raw", ask: message.ask, text: read.value });
            unread();
            refused.add(message.id);
            refuse(read.error);
        });
    };
};

const handle = (a: Analysis, message: Exclude<FromWorker, { type: "raw" | "file" }>) => {
    if (message.type === "load") return a.files.need(message.grammars);
    // The rest tell of one open: a message from an open that ended counts for nothing.
    if (message.id !== a.request.id) return;
    switch (message.type) {
        case "chosen":
            return a.progress.chosen(message.paths, message.left, message.short);
        case "read":
            return a.progress.read(message.path, message.state);
        case "followed":
            return a.progress.followed(message.files);
        case "done":
            return a.done(ok({ review: message.review, plan: message.plan }));
        // A parser file that couldn't be had is why the worker failed.
        case "parser-failed":
            return a.done(err(a.files.failure() ?? inWords(`Couldn't parse this PR's ${a.files.code()}.`, PARSER_FAILED)));
        // The worker logged it with its stack.
        case "failed":
            return a.done(err(a.files.failure() ?? { kind: "unexpected", message: message.message }));
    }
};

/**
 * `fetch` downloads the parser's files; `github` reads the files the worker asks for, with the reader's token.
 * `connect` starts the worker's side: a worker, or the module itself in the tests.
 */
export const createParser = (deps: { storage: Pick<Storage, "parser" | "saveParser">; fetch: Fetch; github: Pick<Github, "raw">; connect?: Connect }): Parser => {
    const { storage, fetch, connect = connectWorker } = deps;
    const grammars = createGrammars({ storage, fetch });
    const read = createReads(deps.github);
    const queue = serial();
    /** The open under way, and how many opens have begun: each one's id. */
    const state: { analysis: Analysis | null; begun: number } = { analysis: null, begun: 0 };

    /** The open under way goes on in a fresh worker, and fails in words when that one breaks too. */
    const broken = () => {
        const a = state.analysis;
        if (!a) return;
        if (a.restarted) return a.done(err(inWords("The parser stopped while reading this PR. Try again.", PARSER_FAILED)));
        a.restarted = true;
        const posted = link.post(a.request);
        if (!posted.ok) a.done(posted);
    };

    const link = createWorkerLink({
        connect,
        broken,
        receive: (to, message) => {
            // Reads don't wait on the open under way: one that ended may still have some in flight.
            if (message.type === "raw") {
                return read(to, message, (failure) => {
                    if (state.analysis?.request.id === message.id) state.analysis.done(err(failure));
                });
            }
            if (message.type === "file") return void fileFor(message.name).then((bytes) => to.post({ type: "file", ask: message.ask, bytes }));
            if (state.analysis) handle(state.analysis, message);
        },
    });

    /**
     * Every open in a worker shares its parser files, so an ask is answered whether or not an open runs: one left
     * unanswered holds the worker's load, and every open after it, for good. The open under way shows the download.
     */
    const fileFor = async (name: ParserFile): Promise<Uint8Array | null> => {
        if (state.analysis) return state.analysis.files.file(name);
        const got = await grammars.bytes(name, languagesOf([name]).parser, noop);
        return got.ok ? got.value : null;
    };

    const run = async (pr: PrInfo, files: readonly PrFile[], progress: ParserProgress, reads: number | null): Promise<Result<Built, Failure>> => {
        const built = deferred<Result<Built, Failure>>();
        const a: Analysis = { request: { type: "analyse", id: state.begun++, pr, files: [...files], reads }, progress, files: openFiles(grammars, progress), restarted: false, done: built.resolve };
        state.analysis = a;
        const posted = link.post(a.request);
        if (!posted.ok) return posted;
        const result = await built.promise;
        if (!result.ok) return result;
        // A parser file the changed files need that couldn't be had fails the open.
        const loaded = await a.files.loaded();
        return loaded.ok ? result : loaded;
    };

    return {
        analyse: (pr, files, progress, reads = null) =>
            queue(() => {
                link.busy();
                return run(pr, files, progress, reads).finally(() => {
                    state.analysis = null;
                    link.rest();
                });
            }),
    };
};
