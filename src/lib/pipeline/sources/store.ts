import { delay, limitAsync, memoize } from "../../../vendor/es-toolkit.ts";
import type { Facts } from "../../engine/pack.ts";
import { READ } from "../../board/limits.ts";
import { DONE, eachInTurn, type Result } from "../../core/result.ts";

// Null when the head commit has no such file.
export type Read = (path: string) => Promise<string | null>;

export type ParserUnavailable = { kind: "parser-unavailable" };

// Null when no parser reads the file: another language, `@flow`, or too many errors. ParserUnavailable ends the PR's reading.
export type Parse = (path: string, text: string) => Promise<Result<Facts | null, ParserUnavailable>>;

export const usable = (text: string | null): text is string => text !== null && text.length <= READ.chars;

export type Store = ReturnType<typeof createStore>;

export const createStore = (read: Read, parse: Parse) => {
    const limited = limitAsync(read, READ.inFlight);
    const answers = new Map<string, Promise<string | null>>();
    // Whether a path is there, from each read that answered: a failed read says nothing of it.
    const found = new Map<string, boolean>();
    // A read that fails gives null, as a missing file does, and the PR reads on without it.
    const once = memoize(
        (path: string): Promise<string | null> =>
            limited(path).then(
                (text) => (found.set(path, text !== null), text),
                () => null
            ),
        { cache: answers }
    );
    const texts = new Map<string, string>();
    const facts = new Map<string, Facts>();

    const take = async (path: string, text: string | null): Promise<Result<void, ParserUnavailable>> => {
        if (!usable(text)) return DONE;
        texts.set(path, text);
        const parsed = await parse(path, text);
        if (!parsed.ok) return parsed;
        if (parsed.value) facts.set(path, parsed.value);
        // Lets the worker answer other extensions between files.
        await delay(0);
        return DONE;
    };

    // Asks for every path at once, then hands each answer on in order, stopping at the first error.
    const inOrder = <E>(paths: readonly string[], each: (path: string, text: string | null) => Promise<Result<void, E>>): Promise<Result<void, E>> => {
        const asked = paths.map((path) => once(path));
        return eachInTurn(paths.entries(), async ([i, path]) => each(path, await asked[i]));
    };

    return { once, found, asked: (path: string) => answers.has(path), requests: () => answers.size, texts, facts, take, inOrder };
};
