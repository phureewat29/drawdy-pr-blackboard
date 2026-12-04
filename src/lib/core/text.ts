export const count = (n: number): string => n.toLocaleString("en-US");

export const plural = (n: number, one: string, many = `${one}s`): string => `${count(n)} ${n === 1 ? one : many}`;

export const firstPart = (name: string): string => name.split(".")[0];

export const lastPart = (name: string): string => name.slice(name.lastIndexOf(".") + 1);

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const expandTabs = (text: string): string => text.replace(/\t/g, "    ");

export const wordSet = (words: string): ReadonlySet<string> => new Set(words.split(" "));

const COMMENTS = /\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;

// Strings aren't read: a `//` inside one cuts it too.
export const stripComments = (text: string): string => text.replace(COMMENTS, "");

// -1 when the first `(` at or after `from` never closes. A `)` before that `(` throws the count off.
export const closingParen = (items: ArrayLike<string>, from: number): number => {
    let depth = 0;
    // hot path: a one-pass bracket scanner, the nesting depth its state
    for (let k = from; k < items.length; k++) {
        if (items[k] === "(") depth++;
        if (items[k] === ")" && --depth === 0) return k;
    }
    return -1;
};

export const skipWhile = (text: string, from: number, skip: (char: string) => boolean): number => {
    let i = from;
    // hot path: a one-pass character scanner whose cursor is the answer
    while (i < text.length && skip(text[i])) i++;
    return i;
};

// A Map, since a token's type may be `constructor`. Both literals: `new Set(CLOSER_OF.values())` would stay in every bundle that imports this file.
const CLOSER_OF: ReadonlyMap<string, string> = new Map([["(", ")"], ["[", "]"], ["{", "}"]]);
const CLOSERS: ReadonlySet<string> = new Set([")", "]", "}"]);

export const bracketsBalance = (tokens: Iterable<string>): boolean =>
    Array.from(tokens).reduce<string[] | null>((wanted, token) => {
        if (wanted === null) return null;
        const closer = CLOSER_OF.get(token);
        if (closer) wanted.push(closer);
        return CLOSERS.has(token) && wanted.pop() !== token ? null : wanted;
    }, [])?.length === 0;

export const lineStartsOf = (text: string): number[] => {
    const starts = [0];
    // hot path: lib.dom.d.ts and _tsc.js in 4.5 ms by indexOf, 9.6 ms by split and reduce, 15.2 ms a character at a time
    for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
    return starts;
};

// 1-based.
export const lineAt = (starts: readonly number[], offset: number): number => {
    let lo = 0;
    let hi = starts.length - 1;
    // hot path: 200,000 lookups in _tsc.js take 20 ms as this loop, 50 ms as a recursive search
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= offset) lo = mid;
        else hi = mid - 1;
    }
    return lo + 1;
};
