import type { Github } from "../../lib/github/github.ts";

/** A file's text at a commit, or null when GitHub doesn't send it; a private repository's is read with the reader's token. */
export type ReadFile = (fullName: string, sha: string, path: string, isPrivate: boolean) => Promise<string | null>;

/** How many files the session keeps: the last ones asked for. */
const KEEP = 24;

/**
 * Reads files at a commit with `github.raw`, which costs no API quota for a public repository. Each is read once
 * while it is kept; asking for it again makes it the newest. A failed read is not kept, so the next click tries again.
 */
export const createFileReader = (github: Pick<Github, "raw">): ReadFile => {
    const kept = new Map<string, Promise<string | null>>();
    return (fullName, sha, path, isPrivate) => {
        const key = `${fullName}@${sha}:${path}`;
        const known = kept.get(key);
        if (known) {
            kept.delete(key);
            kept.set(key, known);
            return known;
        }
        const text = github.raw(fullName, sha, path, isPrivate).then((read) => {
            if (read.ok) return read.value;
            // The pane offers Try again whatever the reason.
            console.warn(`[pr-blackboard] couldn't read ${path} at ${sha}`, read.error);
            return null;
        });
        kept.set(key, text);
        void text.then((got) => {
            if (got === null && kept.get(key) === text) kept.delete(key);
        });
        // The oldest go first: a Map keeps its keys in the order they were set.
        [...kept.keys()].slice(0, Math.max(0, kept.size - KEEP)).forEach((old) => kept.delete(old));
        return text;
    };
};
