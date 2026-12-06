import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PrFile, PrInfo } from "../lib/github/github.ts";
import { filesOf, prInfoOf } from "../lib/github/answers.ts";
import { parsePrUrl, type PrRef } from "../lib/github/pr-ref.ts";
import { invariant } from "../vendor/es-toolkit.ts";
import * as z from "../vendor/zod.ts";
import { analyse } from "../lib/pipeline/analyse.ts";
import type { Review } from "../lib/board/review.ts";
import { testParse } from "./parser.ts";
import { valueOf } from "./result.ts";

const SAVED = z.object({ pull: z.record(z.string(), z.unknown()), files: z.array(z.unknown()), raw: z.optional(z.record(z.string(), z.string())) });
/** The fields of a saved PR that tests read. */
const PULL = z.object({ html_url: z.string(), body: z.nullable(z.string()), head: z.object({ sha: z.string(), repo: z.object({ full_name: z.string() }) }) });

/**
 * A PR saved from GitHub, by its file in test/fixtures or its absolute path: `pull` and `files` as the API answers
 * them, and `raw`, every file the read tier fetches that answers, by path. A path not in `raw` is a 404. `pull` keeps
 * every field GitHub gave, so a test can serve it again whole.
 */
export const readSaved = (file: string) => {
    const saved = SAVED.parse(JSON.parse(readFileSync(file.startsWith("/") ? file : join(import.meta.dirname, "fixtures", file), "utf8")));
    return { pull: { ...PULL.parse(saved.pull), ...saved.pull }, files: saved.files, raw: saved.raw ?? {} };
};

type Saved = ReturnType<typeof readSaved>;

/** A saved PR as the GitHub client reads it: its PR and file list through the client's own mapping (`github/answers.ts`). */
const load = (saved: Saved, ref: PrRef) => {
    const pr = prInfoOf(saved.pull, ref);
    invariant(pr, `not a PR as GitHub answers one: ${ref.owner}/${ref.name}#${ref.number}`);
    return { pr, files: filesOf(saved.files), raw: new Map(Object.entries(saved.raw)) };
};

export type SavedPr = { pr: PrInfo; files: readonly PrFile[]; raw: ReadonlyMap<string, string> };

/** The review built for a saved PR, its files read from `raw`. */
export const reviewOf = async (saved: SavedPr): Promise<Review> => (await valueOf(analyse(saved.pr, saved.files, async (path) => saved.raw.get(path) ?? null, testParse))).review;

export const honoFixture = () => load(readSaved("hono-5513.json"), { owner: "honojs", name: "hono", number: 5513 });

/** excalidraw/excalidraw#12237: 31 changed declarations in one thread, the stress case for strings and Markdown. */
export const excalidrawFixture = () => load(readSaved("excalidraw-12237.json"), { owner: "excalidraw", name: "excalidraw", number: 12237 });

/** Any PR saved in the fixtures' shape, by its file's absolute path: for previewing a board before it becomes a fixture. */
export const savedPr = (path: string) => {
    const saved = readSaved(path);
    const ref = parsePrUrl(saved.pull.html_url);
    invariant(ref, `${path} holds no PR link`);
    return load(saved, ref);
};
