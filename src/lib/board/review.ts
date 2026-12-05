/**
 * A pin is one thing the board holds, the PR included; its card is how it looks; pinning puts the pins on the canvas.
 * A link joins two pins; the canvas draws it as a string, and the reader's words call it a line.
 */

import type { Hunk } from "./diff.ts";
import type { FileStatus, PrInfo } from "../github/github.ts";
import type { Facts, Linker, Ref, UnitKind } from "../engine/pack.ts";
import type { FileRole, Language } from "../registry/language.ts";
import type { TestCase } from "./test-cases.ts";

// A value, not only a type: the driver checks a string's mark against it.
export const LINK_KINDS = ["calls", "uses", "context", "tests", "imports"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

export type ChangedUnit = {
    /** `path:line`, unique within a PR: the line its name is on. */
    id: string;
    path: string;
    lang: Language;
    /** The name as code refers to it, such as `toError` or `#handleError`. */
    name: string;
    /** The name as a reader sees it, such as `toError()` or `class Hono`. */
    cardName: string;
    kind: UnitKind;
    /** `new` when the declaration itself is an added line. */
    status: "new" | "changed";
    start: number;
    end: number;
    /** The changed lines, as head positions; `start` and `end` span the declaration. */
    from: number;
    to: number;
    add: number;
    del: number;
};

/** Changed lines outside any declaration, such as imports. */
export type LooseChange = { path: string; from: number; to: number; add: number; del: number };

export type ReviewFile = {
    path: string;
    previousPath?: string;
    status: FileStatus;
    role: FileRole;
    lang: Language;
    additions: number;
    deletions: number;
    hunks: Hunk[];
    /** False when GitHub left the diff out. */
    hasPatch: boolean;
    /** Head line count, set only when the file was read or the PR adds it whole. */
    lines?: number;
    units: ChangedUnit[];
    loose: LooseChange[];
    cases: TestCase[];
};

type PinStatus = "new" | "changed" | "unchanged";
// `under` is the row under a thread: its tests, and file cards whose every link goes into it. `rest` is the bottom row.
export type Lane = "flow" | "under" | "rest";

type PinBase = {
    id: string;
    name: string;
    /** The head lines the card covers. */
    from: number;
    to: number;
    /** The band it belongs to; the bottom row counts as the band after the last. */
    band: number;
    lane: Lane;
    /** Callers left, what they call right. */
    column: number;
    status: PinStatus;
    add: number;
    del: number;
};

type ChangePin = PinBase & { kind: "change"; path: string; symbol: ChangedUnit; head: string[] };
type ContextPin = PinBase & { kind: "context"; path: string; head: string[] };

export type Pin =
    | (PinBase & { kind: "pr"; path?: undefined })
    | ChangePin
    | ContextPin
    | (PinBase & { kind: "test"; path: string })
    /** `ranges`, in head lines, when the card shows only some of the file's changes. */
    | (PinBase & { kind: "file"; path: string; ranges?: { from: number; to: number }[] });

export type DeclarationPin = ChangePin | ContextPin;

export const isDeclaration = (pin: Pin): pin is DeclarationPin => pin.kind === "change" || pin.kind === "context";

export type CodePin = Exclude<Pin, { kind: "pr" }>;

export type Link = {
    id: string;
    from: string;
    to: string;
    kind: LinkKind;
    /** How a context link reads: `calls` when one of its references is a call, else `uses`. */
    reads?: "calls" | "uses";
    /** Head line in `from` where the string starts. */
    at?: number;
    /** The head lines in `from` that make the link: its calls for `calls`, else every reference. */
    rows: number[];
};

export type LinkWord = Exclude<LinkKind, "context">;

export const wordOf = (l: Pick<Link, "kind" | "reads">): LinkWord => (l.kind === "context" ? (l.reads ?? "calls") : l.kind);

export type Band = {
    /** The changed declarations nothing else in the thread links to. */
    entries: string[];
};

export type Review = {
    pr: PrInfo;
    files: ReviewFile[];
    /** Declarations when PR Blackboard could read them, otherwise whole files. */
    mode: "units" | "files";
    pins: Pin[];
    links: Link[];
    bands: Band[];
    /** Every pin by id in board order: left to right along each band, the row under it, then the bottom row. */
    order: string[];
    /** What the card limit left off; a file counts only when none of its declarations does. */
    unpinned: { functions: number; files: number };
};

export type Draft = Pick<Review, "mode" | "pins" | "links" | "bands">;

/**
 * `cardNames` holds only the names linkers give their units (`Server.Start()`); `cardNameOf` gives the rest. The linkers
 * come in through here, so this module never imports them.
 */
export type Analysed = {
    texts: ReadonlyMap<string, string>;
    facts: ReadonlyMap<string, Facts>;
    refs: readonly Ref[];
    cardNames: ReadonlyMap<string, string>;
    isImport: (path: string) => Linker["isImport"];
};

/**
 * A file with no card keeps its name, role and counts but not its diff, which for Bun's 2,188-file rewrite would cross
 * to the driver as 84 MB.
 */
export const compact = (review: Review): Review => {
    const carded = new Set(review.pins.map((p) => p.path));
    return { ...review, files: review.files.map((f) => (carded.has(f.path) ? f : { ...f, hunks: [], units: [], loose: [], cases: [] })) };
};
