import { err, type Result } from "../../lib/core/result.ts";
import type { ParserFile } from "../../worker/protocol.ts";
import { DONE, type Failure } from "../report/failure.ts";
import { languagesOf, type Grammars } from "./grammars.ts";
import type { Download, Progress } from "../report/progress.ts";

export type OpenFiles = {
    /** The grammars the changed files need, as the worker tells them: they and the runtime load beside the reads. */
    need: (grammars: string[]) => void;
    /** A file the worker asked for; null when it can't be had, which `failure` keeps. */
    file: (name: ParserFile) => Promise<Uint8Array | null>;
    /** Once what `need` started has loaded: the first file that couldn't be had, if any. */
    loaded: () => Promise<Result<void, Failure>>;
    /** The first file that couldn't be had; null when none failed. */
    failure: () => Failure | null;
    /** The changed files' code, as the reader is told it: `TypeScript`, or `code`. */
    code: () => string;
};

/** A failure outweighs a download under way, which outweighs one done. */
const WEIGHT: Record<Download, number> = { done: 0, active: 1, failed: 2 };

const worse = (a: Download | undefined, b: Download): Download => (a && WEIGHT[a] > WEIGHT[b] ? a : b);

/** A language is a row while one of its files downloads, its grammar or the runtime every language needs; done when they are, failed when one failed. */
const rowsOf = (downloads: ReadonlyMap<ParserFile, Download>, needed: readonly string[]): Map<string, Download> =>
    [...downloads]
        .flatMap(([name, state]) => (name === "runtime" ? needed : [name]).map((g) => [languagesOf([g]).code, state] as const))
        .reduce((rows, [language, state]) => rows.set(language, worse(rows.get(language), state)), new Map<string, Download>());

type FilesState = { needed: readonly string[]; loading: Promise<unknown>; failure: Failure | null };

export const openFiles = (grammars: Pick<Grammars, "bytes">, progress: Pick<Progress, "parser">): OpenFiles => {
    const state: FilesState = { needed: [], loading: Promise.resolve(), failure: null };
    /** Each parser file this open downloads: files from storage are not here. */
    const downloads = new Map<ParserFile, Download>();
    /** Each language's row as last told. */
    const told = new Map<string, Download>();

    const report = () =>
        [...rowsOf(downloads, state.needed)]
            .filter(([language, row]) => told.get(language) !== row)
            .forEach(([language, row]) => {
                told.set(language, row);
                progress.parser(language, row);
            });

    const bytes = async (name: ParserFile): Promise<Result<Uint8Array, Failure>> => {
        const got = await grammars.bytes(name, languagesOf(state.needed).parser, () => {
            downloads.set(name, "active");
            report();
        });
        if (!got.ok) state.failure ??= got.error;
        if (!downloads.has(name)) return got;
        downloads.set(name, got.ok ? "done" : "failed");
        report();
        return got;
    };

    return {
        need: (names) => {
            state.needed = names;
            if (names.length === 0) return;
            state.loading = Promise.all(["runtime", ...names].map(bytes));
        },
        file: async (name) => {
            const got = await bytes(name);
            return got.ok ? got.value : null;
        },
        loaded: async () => {
            await state.loading;
            return state.failure ? err(state.failure) : DONE;
        },
        failure: () => state.failure,
        code: () => languagesOf(state.needed).code,
    };
};
