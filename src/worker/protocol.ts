/** The messages between the driver and the parser worker. Types only: the worker's bundle gains nothing from them. */

import type { PrFile, PrInfo } from "../lib/github/github.ts";
import type { BoardPlan } from "../lib/board/layout.ts";
import type { Review } from "../lib/board/review.ts";

/** A file the parser needs: the tree-sitter runtime (`runtime`), or a grammar by its name. */
export type ParserFile = string;

export type ToWorker =
    /** `reads` caps the requests a private PR's files may take, null for a public PR. */
    | { type: "analyse"; id: number; pr: PrInfo; files: PrFile[]; reads: number | null }
    /** The bytes of a file asked for, checked; null when the driver couldn't have them. */
    | { type: "file"; ask: number; bytes: Uint8Array | null }
    /** The text of a file asked for, as `Github.raw` reads it: null when it can't be read; `failed` when the read threw. */
    | { type: "raw"; ask: number; text: string | null; failed?: true };

export type ReadOutcome = "done" | "long" | "missing";

export type FromWorker =
    /** The grammars the changed files need, so the driver loads them beside the reads. */
    | { type: "load"; id: number; grammars: string[] }
    | { type: "file"; ask: number; name: ParserFile }
    /** A file at a commit for open `id`, which the driver reads from raw.githubusercontent.com, or with the reader's token from a private repository. */
    | { type: "raw"; id: number; ask: number; fullName: string; sha: string; path: string; private: boolean }
    /** The changed files read whole, in reading order, how many more the read limits leave unread, and how many of those for want of requests. */
    | { type: "chosen"; id: number; paths: string[]; left: number; short: number }
    /** A changed file read and parsed, too long to use, or not found at the head commit: in the order they are read. */
    | { type: "read"; id: number; path: string; state: ReadOutcome }
    /** How many other files have been read so far: configs, imports and package markers, which the links come from. */
    | { type: "followed"; id: number; files: number }
    /** The review as the driver keeps it (`compact`), and its board's plan. */
    | { type: "done"; id: number; review: Review; plan: BoardPlan }
    /** The parser itself couldn't start or load a grammar, rather than a PR it couldn't read. */
    | { type: "parser-failed"; id: number }
    /** The open broke on something else: its error's message. */
    | { type: "failed"; id: number; message: string };
