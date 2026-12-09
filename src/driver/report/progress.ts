/**
 * An open's loading steps, as the panel lists them in the manner of a CI job: each step's state, at its right how far
 * it has got or the time it took, and under the files and parser steps a row per file or language.
 */

import type { PrInfo } from "../../lib/github/github.ts";
import { count, plural } from "../../lib/core/text.ts";
import type { Annotation, LoadStage, StageRow, StageState } from "../../shared/protocol.ts";
import { noop, sortBy } from "../../vendor/es-toolkit.ts";
import type { ReadOutcome } from "../../worker/protocol.ts";
import { notFound, notRead, tooLong } from "./warnings.ts";

/** The loading view's steps; the parser's shows only while a parser downloads, beside the reads. */
export type StageKey = "pr" | "parser" | "files" | "link" | "pin";

export type Download = "active" | "done" | "failed";

export type Progress = {
    /** `count` is how far it has got of how many (`[8, 23]`). */
    step: (step: StageKey, state: "active" | "done", words?: { label?: string; note?: string; count?: [number, number] }) => void;
    /** The changed files read whole, in reading order, how many more the read limits leave out, and how many of those for want of GitHub requests. */
    chosen: (paths: readonly string[], left: number, short?: number) => void;
    /** Each changed file in reading order. */
    read: (path: string, state: ReadOutcome) => void;
    /** How many files have been read to follow imports. */
    followed: (files: number) => void;
    parser: (language: string, state: Download) => void;
    /** The loading view shows the PR, and what a private repository means for the board, before any card is pinned. */
    pr: (info: PrInfo) => void;
};

/** Progress nobody shows: a teammate's View file that builds the review. */
export const quiet: Progress = { step: noop, chosen: noop, read: noop, followed: noop, parser: noop, pr: noop };

/** What reading left out: `left` is how many changed files the read limits left unread, `short` how many of them for want of GitHub requests. */
export type Unread = { left: number; short: number; long: string[]; missing: string[] };

export type Job = Progress & {
    /** The step ends with a warning. */
    warn: (step: StageKey, warning: Annotation | null) => void;
    /** The step the open is at: one that failed, else the last under way. */
    at: () => StageKey | undefined;
    /** The step the open is at fails, and `why` goes under the steps. */
    fail: (why: Annotation) => void;
    steps: () => LoadStage[];
    warnings: () => Annotation[];
    failure: () => Annotation | null;
    /** The words of the step under way, else of the last one done: a rebuild's line. */
    current: () => string;
    unread: () => Unread;
    info: () => PrInfo | null;
};

/** Rows shown under a step before `+ N more`. */
const MAX_ROWS = 10;

/** A step as the job keeps it: `started` and `ended` time it. */
type Step = { key: StageKey; label: string; note?: string; count?: [number, number]; state: StageState; started?: number; ended?: number };

type Reads = { files: readonly string[]; outcomes: ReadonlyMap<string, ReadOutcome>; followed: number; languages: ReadonlyMap<string, Download> };

/** The time a step took, as CI shows it: `0.4 s`, `12 s`. */
const took = (ms: number): string => (ms < 9950 ? `${Math.max(0.1, Math.round(ms / 100) / 10).toFixed(1)} s` : `${count(Math.round(ms / 1000))} s`);

/** A changed file's row: done, a warning when too long or not found, under way when it is the next to read. */
const rowState = (got: ReadOutcome | undefined, next: boolean): StageState => {
    if (got) return got === "done" ? "done" : "warning";
    return next ? "active" : "todo";
};

const rowsOf = (s: Step, { files, outcomes, languages }: Reads): Pick<LoadStage, "rows" | "more"> => {
    if (s.state !== "active" && s.state !== "failed") return {};
    if (s.key === "parser") return { rows: [...languages].map(([label, state]): StageRow => ({ label, state })) };
    if (s.key !== "files" || files.length === 0) return {};
    // The first file not yet read is the one under way: the reads come in order.
    const next = files.findIndex((p) => !outcomes.has(p));
    const rows = files.slice(0, MAX_ROWS).map((label, i): StageRow => ({ label, state: rowState(outcomes.get(label), i === next && s.state === "active"), file: true }));
    return files.length > MAX_ROWS ? { rows, more: files.length - MAX_ROWS } : { rows };
};

/** At a step's right: how far it has got while it runs, and where it stopped if it failed on the way; else the time it took. */
const metaOf = (s: Step, { files, outcomes, followed }: Reads): string | undefined => {
    const counted = s.count ? `${count(s.count[0])} / ${count(s.count[1])}` : undefined;
    if (s.state === "failed" && counted) return counted;
    if (s.started !== undefined && s.ended !== undefined) return took(s.ended - s.started);
    if (s.state !== "active") return undefined;
    if (counted) return counted;
    if (s.key === "files" && files.length > 0) return `${count(outcomes.size)} / ${count(files.length)}`;
    if (s.key === "link" && followed > 0) return plural(followed, "file");
    return undefined;
};

const loadStepOf = (s: Step, reads: Reads): LoadStage => {
    const meta = metaOf(s, reads);
    return { key: s.key, label: s.label, ...(s.note ? { note: s.note } : {}), state: s.state, ...(meta ? { meta } : {}), ...rowsOf(s, reads) };
};

/** The steps in the order the loading view lists them; one added later goes in its place. */
const ORDER: StageKey[] = ["pr", "parser", "files", "link", "pin"];
/** The warnings in the order the PR card gives them (`warningsOf`): the card limit's first, then the PR's, then the files'. */
const WARNING_ORDER: StageKey[] = ["pin", "pr", "files", "parser", "link"];

type Warned = { step: StageKey; note: Annotation };

/** `left` is how many changed files the read limits leave unread, `short` how many of them for want of GitHub requests. */
export type JobState = {
    steps: readonly Step[];
    warnings: readonly Warned[];
    failure: Annotation | null;
    files: readonly string[];
    left: number;
    short: number;
    outcomes: Map<string, ReadOutcome>;
    followed: number;
    languages: Map<string, Download>;
    info: PrInfo | null;
};

type Words = Parameters<Progress["step"]>[2];

const startState = (): JobState => ({
    steps: [
        { key: "pr", label: "Reading the PR", state: "todo" },
        { key: "files", label: "Reading the changed files", state: "todo" },
        { key: "link", label: "Finding the lines", state: "todo" },
        { key: "pin", label: "Pinning the cards", state: "todo" },
    ],
    warnings: [],
    failure: null,
    files: [],
    left: 0,
    short: 0,
    outcomes: new Map(),
    followed: 0,
    languages: new Map(),
    info: null,
});

const atStep = (steps: readonly Step[]) => steps.find((s) => s.state === "failed") ?? steps.findLast((s) => s.state === "active");

/** `s` ends in `state` at `at`; one that has ended already stays as it was. */
const ended = (s: Step, state: StageState, at: number): Step => (s.state === "done" || s.state === "warning" || s.state === "failed" ? s : { ...s, state, ended: at });

/** The state a step ends in by itself: a warning once one was given it. */
const endOf = (warnings: readonly Warned[], key: StageKey): StageState => (warnings.some((w) => w.step === key) ? "warning" : "done");

const filesWith = ({ files, outcomes }: Pick<JobState, "files" | "outcomes">, outcome: Exclude<ReadOutcome, "done">) => files.filter((p) => outcomes.get(p) === outcome);

/**
 * The steps once `key` starts, or ends when `state` is done. Starting a step ends the ones before it, but the
 * parser's, which runs beside the reads and ends on its own; a step before it that never ran is dropped: a stored
 * review is pinned without reading or linking.
 */
export const afterStep = (job: Pick<JobState, "steps" | "warnings">, key: StageKey, state: "active" | "done", at: number, words: Words = {}): Pick<JobState, "steps"> => {
    const known = job.steps.find((s) => s.key === key);
    const worded: Step = { ...(known ?? { key, label: words.label ?? "", state: "todo" }), ...words };
    const begun: Step = worded.state === "todo" ? { ...worded, state: "active", started: at } : worded;
    const own = state === "done" ? ended(begun, endOf(job.warnings, key), at) : begun;
    const before = (o: Step) => o !== known && o.key !== "parser" && ORDER.indexOf(o.key) < ORDER.indexOf(key);
    const endBefore = (o: Step) => (key !== "parser" && before(o) && o.state === "active" ? ended(o, endOf(job.warnings, o.key), at) : o);
    const others = job.steps.filter((o) => o !== known && !(before(o) && o.state === "todo")).map(endBefore);
    return { steps: sortBy([...others, own], [(o) => ORDER.indexOf(o.key)]) };
};

/** Once every chosen file is read, what reading left out warns on the files step, and finding the lines starts. Until then, nothing changes. */
export const afterReads = (job: JobState, at: number): Pick<JobState, "steps" | "warnings"> => {
    if (job.outcomes.size < job.files.length) return { steps: job.steps, warnings: job.warnings };
    const found = [notRead(job.left, job.short), tooLong(filesWith(job, "long")), notFound(filesWith(job, "missing"))].flatMap((note): Warned[] => (note ? [{ step: "files", note }] : []));
    const warnings = [...job.warnings, ...found];
    return { warnings, ...afterStep({ steps: job.steps, warnings }, "link", "active", at) };
};

/** The parser's step as a download changes: done once the last parser downloads, failed when one fails; a language an import needs later opens it again. */
export const afterDownload = (job: Pick<JobState, "steps" | "warnings" | "languages">, at: number): Pick<JobState, "steps"> => {
    const states = [...job.languages.values()];
    const label = states.length === 1 ? "Downloading the parser" : `Downloading ${states.length} parsers`;
    const downloading = (s: Step): Step => {
        if (states.includes("failed")) return ended(s, "failed", at);
        if (states.every((x) => x === "done")) return ended(s, endOf(job.warnings, "parser"), at);
        return s.state === "done" ? { ...s, state: "active", ended: undefined } : s;
    };
    return { steps: job.steps.map((s) => (s.key === "parser" ? downloading({ ...s, label }) : s)) };
};

/** A warning found on a step's way: one that ended done ends with the warning instead. */
export const afterWarning = (job: Pick<JobState, "steps" | "warnings">, key: StageKey, note: Annotation): Pick<JobState, "steps" | "warnings"> => ({
    warnings: [...job.warnings, { step: key, note }],
    steps: job.steps.map((s) => (s.key === key && s.state === "done" ? { ...s, state: "warning" } : s)),
});

/** The open fails: the step it is at fails, what ran beside it stops where it was, and `why` goes under the steps. */
export const afterFailure = (job: Pick<JobState, "steps">, why: Annotation, at: number): Pick<JobState, "steps" | "failure"> => {
    const failed = atStep(job.steps);
    const stopped = (s: Step): Step => (s.state === "active" ? { ...s, state: "todo" } : s);
    return { failure: why, steps: job.steps.map((s) => (s === failed ? ended(s, "failed", at) : stopped(s))) };
};

export const createJob = (now: () => number = Date.now): Job => {
    const state = startState();

    const step: Progress["step"] = (key, to, words) => void Object.assign(state, afterStep(state, key, to, now(), words));
    const endFilesOnceRead = () => void Object.assign(state, afterReads(state, now()));

    return {
        step,
        chosen: (paths, unread, short = 0) => {
            state.files = [...paths];
            state.left = unread;
            state.short = short;
            if (paths.length > 0) return step("files", "active", { label: `Reading ${plural(paths.length, "changed file")}` });
            state.steps = state.steps.filter((s) => s.key !== "files");
            endFilesOnceRead();
        },
        read: (path, outcome) => {
            if (!state.files.includes(path) || state.outcomes.has(path)) return;
            state.outcomes.set(path, outcome);
            endFilesOnceRead();
        },
        followed: (n) => {
            state.followed = n;
        },
        pr: (read) => {
            state.info = read;
        },
        info: () => state.info,
        parser: (language, download) => {
            if (!state.steps.some((s) => s.key === "parser")) step("parser", "active");
            if (state.languages.get(language) === "failed") return;
            state.languages.set(language, download);
            Object.assign(state, afterDownload(state, now()));
        },
        warn: (key, warning) => {
            if (warning) Object.assign(state, afterWarning(state, key, warning));
        },
        at: () => atStep(state.steps)?.key,
        fail: (why) => void Object.assign(state, afterFailure(state, why, now())),
        steps: () => state.steps.map((s) => loadStepOf(s, state)),
        warnings: () => sortBy(state.warnings, [(w) => WARNING_ORDER.indexOf(w.step)]).map((w) => w.note),
        failure: () => state.failure,
        current: () => (state.steps.find((s) => s.state === "active") ?? state.steps.findLast((s) => s.state !== "todo") ?? state.steps[0]).label,
        unread: () => ({ left: state.left, short: state.short, long: filesWith(state, "long"), missing: filesWith(state, "missing") }),
    };
};
