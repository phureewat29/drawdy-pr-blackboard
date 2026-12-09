/**
 * This device's storage, Drawdy's per-extension kv-storage, and the one place it is read: each entry by its key,
 * through a zod schema, so an older version's copy, or anything unexpected, reads as nothing. Without the storage
 * permission nothing is kept, and every read is nothing.
 */

import type { Review } from "../../lib/board/review.ts";
import * as z from "../../vendor/zod.ts";
import type { Ddp } from "./ddp.ts";

/** Bump when the shape of a stored review, or how a review is built, changes, so old copies are refetched. */
const REVIEW_VERSION = 14;

/**
 * A stored review's envelope. Its body is the parser's output as it was sent: a full Review schema would cost the
 * bundle more than it guards, so the version, which bumps whenever that shape changes, stands for one (`isReview`).
 */
const reviewEntry = z.object({ version: z.literal(REVIEW_VERSION), sha: z.string(), review: z.unknown() });

/** A body under this version's envelope is what this version's `saveReview` kept. */
const isReview = (body: unknown): body is Review => typeof body === "object" && body !== null && "pr" in body && "pins" in body;

const parserEntry = z.object({ sha256: z.string(), blob: z.instanceof(Blob) });

/** This device's note that a token was saved, and whose it is once GitHub said: not a secret. */
const noteEntry = z.object({ login: z.optional(z.nullable(z.string())) });

const NOTE_KEY = "github-token-owner";

export type Storage = {
    /** The review last built for a PR, when it is for this head commit. */
    review: (pr: string, sha: string) => Promise<Review | null>;
    /** Keeps a review as the parser sent it: compact, only what the board and View file need. */
    saveReview: (pr: string, review: Review) => Promise<void>;
    parser: (file: string) => Promise<z.Infer<typeof parserEntry> | null>;
    saveParser: (file: string, sha256: string, data: Uint8Array<ArrayBuffer>) => Promise<void>;
    /** Null when this device has no note: no token was saved here. */
    tokenNote: () => Promise<{ login: string | null } | null>;
    /** Notes a token saved, and whose; or, with `null`, forgets that one was. */
    noteToken: (saved: { login: string | null } | null) => Promise<void>;
};

export const createStorage = (ddp: Ddp): Storage => {
    // A refusal is the storage permission turned off, so it reads as nothing kept, and isn't logged.
    const raw = async (key: string): Promise<unknown> => {
        const got = await ddp.call({ type: "command:kv-storage:get", req: { key } });
        return got.ok ? got.value.got : undefined;
    };
    const keep = async (key: string, payload: Record<string, unknown>) => void (await ddp.call({ type: "command:kv-storage:set", req: { key, payload } }));

    return {
        review: async (pr, sha) => {
            const entry = reviewEntry.safeParse(await raw(`review:${pr}`)).data;
            return entry?.sha === sha && isReview(entry.review) ? entry.review : null;
        },
        saveReview: (pr, review) => keep(`review:${pr}`, { version: REVIEW_VERSION, sha: review.pr.headSha, review }),
        parser: async (file) => parserEntry.safeParse(await raw(`wasm:${file}`)).data ?? null,
        saveParser: (file, sha256, data) => keep(`wasm:${file}`, { sha256, blob: new Blob([data]) }),
        tokenNote: async () => {
            const note = noteEntry.safeParse(await raw(NOTE_KEY)).data;
            return note ? { login: note.login ?? null } : null;
        },
        noteToken: async (saved) => {
            if (saved) return keep(NOTE_KEY, saved);
            await ddp.call({ type: "command:kv-storage:delete", req: { key: NOTE_KEY } });
        },
    };
};
