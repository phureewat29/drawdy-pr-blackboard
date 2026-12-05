import { runsOf } from "../../../../core/lists.ts";
import { genexEnd } from "./genex.ts";

/** CMake's words around folders and definitions in the commands that set them. */
export const CMAKE_WORDS = new Set(["SYSTEM", "BEFORE", "AFTER", "PUBLIC", "PRIVATE", "INTERFACE", "DIRECTORY", "APPEND", "APPEND_STRING", "PROPERTY", "PROPERTIES", "INCLUDE_DIRECTORIES", "COMPILE_DEFINITIONS", "COMPILE_OPTIONS", "COMPILE_FLAGS", "TARGET", "SOURCE", "GLOBAL", "INSTALL", "CACHE", "TEST", "PARENT_SCOPE", "FORCE", "STRING", "BOOL", "PATH", "FILEPATH", "INTERNAL"]);
/** Where a target command's arguments apply: `plain` where no scope is written. */
type Scope = "plain" | "PUBLIC" | "PRIVATE" | "INTERFACE";
type Scoped = { scope: Scope; items: string[] };
const LINK_SCOPES = new Map<string, Scope>([["PUBLIC", "PUBLIC"], ["PRIVATE", "PRIVATE"], ["INTERFACE", "INTERFACE"], ["LINK_PUBLIC", "PUBLIC"], ["LINK_PRIVATE", "PRIVATE"], ["LINK_INTERFACE_LIBRARIES", "INTERFACE"]]);

/**
 * How much of a quoted argument is read: a longer one, or a quote never closed, is cut there. An assumption: read with no
 * cap, ESP-IDF v6.0.3's longest is 791 characters.
 */
const QUOTED_CAP = 4096;

/** A command: its name, lower-cased, and its arguments, quoted and bracket arguments read whole. */
export type Command = { name: string; args: string[] };

const quotedAt = (text: string, i: number): { value: string; length: number } | null => {
    if (text[i] === '"') {
        const q = /^"((?:\\[\s\S]|[^"\\])*)"?/.exec(text.slice(i, i + QUOTED_CAP));
        return q && { value: q[1], length: q[0].length };
    }
    const b = text[i] === "[" ? /^\[(=*)\[([\s\S]*?)\]\1\]/.exec(text.slice(i)) : null;
    return b && { value: b[2], length: b[0].length };
};

/** A command's arguments, from just after its `(`, and where its `)` is (or the text's end). */
const argumentsAt = (text: string, from: number): { args: string[]; end: number } => {
    const args: string[] = [];
    let depth = 1;
    let i = from;
    let word = "";
    let quoted = false;
    const flush = () => {
        if (word || quoted) args.push(word);
        word = "";
        quoted = false;
    };
    // hot path: a one-pass character scanner that every character of every CMake file read passes through
    while (i < text.length && depth > 0) {
        const c = text[i];
        const q = quotedAt(text, i);
        if (q) {
            word += q.value;
            quoted = true;
            i += q.length;
            continue;
        }
        if (c === "#") {
            const nl = text.indexOf("\n", i);
            i = nl < 0 ? text.length : nl;
            continue;
        }
        if (c === "$" && text[i + 1] === "<") {
            const end = genexEnd(text, i);
            word += text.slice(i, end + 1);
            i = end + 1;
            continue;
        }
        if (c === "(") depth++;
        if (c === ")" && --depth === 0) break;
        if (/\s/.test(c) || c === "(" || c === ")") flush();
        else word += c;
        i++;
    }
    flush();
    return { args, end: i };
};

export const commandsOf = (text: string): Command[] => {
    const out: Command[] = [];
    const re = /#\[(=*)\[[\s\S]*?\]\1\]|#[^\n]*|"(?:\\[\s\S]|[^"\\])*"|([A-Za-z_]\w*)[ \t]*\(/g;
    // hot path: a one-pass tokenizer whose cursor each command's arguments move past them
    for (let m = re.exec(text); m; m = re.exec(text)) {
        if (!m[2]) continue;
        const { args, end } = argumentsAt(text, re.lastIndex);
        out.push({ name: m[2].toLowerCase(), args });
        re.lastIndex = end + 1;
    }
    return out;
};

/** The parts of a target command's arguments after the target, by scope (`target_link_libraries(t a b)`: plain). */
export const scoped = (args: readonly string[]): Scoped[] =>
    runsOf(
        args.slice(1).filter((a) => !/^(?:BEFORE|AFTER|SYSTEM)$/.test(a)),
        (a) => LINK_SCOPES.has(a)
    )
        .map(([first, ...rest]): Scoped => {
            const scope = LINK_SCOPES.get(first);
            return scope ? { scope, items: rest } : { scope: "plain", items: [first, ...rest] };
        })
        .filter((p) => p.items.length > 0);
export const plain = (items: string[]): Scoped[] => [{ scope: "plain", items }];
export const passesOn = (scope: Scope) => scope !== "PRIVATE";
