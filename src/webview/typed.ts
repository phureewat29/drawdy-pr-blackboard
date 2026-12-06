import { parsePrUrl, parseRepoUrl, shortRef } from "../lib/github/pr-ref.ts";

export type Typed =
    | { kind: "empty" }
    | { kind: "pr"; label: string }
    | { kind: "repo"; owner: string; name: string }
    | { kind: "number"; number: number }
    | { kind: "words"; words: string };

const NUMBER = /^#?(\d{1,9})$/;

export const readTyped = (text: string): Typed => {
    const trimmed = text.trim();
    if (!trimmed) return { kind: "empty" };
    const pr = parsePrUrl(trimmed);
    if (pr) return { kind: "pr", label: shortRef(pr) };
    const repo = parseRepoUrl(trimmed);
    if (repo) return { kind: "repo", ...repo };
    const number = NUMBER.exec(trimmed);
    if (number && Number(number[1]) > 0) return { kind: "number", number: Number(number[1]) };
    return { kind: "words", words: trimmed };
};

// In one repository's filter, `ci/cd` is words, not a repository.
export const readFilter = (text: string): Typed => {
    const typed = readTyped(text);
    return typed.kind === "repo" ? { kind: "words", words: text.trim() } : typed;
};

export const filterWords = (typed: Typed): string => {
    if (typed.kind === "words") return typed.words.toLowerCase();
    return typed.kind === "number" ? String(typed.number) : "";
};
