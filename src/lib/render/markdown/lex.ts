import { attempt, invariant } from "../../../vendor/es-toolkit.ts";
import { Lexer } from "../../../vendor/marked.ts";

// `lead`: the rest of the quote's first paragraph, null when blank.
type Alert = { kind: string; lead: MdToken[] | null };

// Some of `marked`'s fields; `alert` is PR Blackboard's own, set at lexing.
export type MdToken = {
    type: string;
    raw?: string;
    text?: string;
    tokens?: MdToken[];
    depth?: number;
    lang?: string;
    ordered?: boolean;
    start?: number | "";
    items?: MdToken[];
    task?: boolean;
    checked?: boolean;
    href?: string;
    header?: { tokens: MdToken[]; align: string | null }[];
    rows?: { tokens: MdToken[]; align: string | null }[][];
    align?: (string | null)[];
    alert?: Alert;
};

/**
 * `marked`'s emphasis scan grows with the square of a run's `*`, `_` and `~`: a 64 KB paragraph of `*a _b` takes 12 s.
 * Backticks and brackets cost nothing like it. A run with `few` of them lexes at any length; a denser one only when
 * `short`, the description spending at most `dense` on those, in characters squared (about 100 ms). Any other run
 * shows as typed.
 */
const INLINE = { short: 2000, few: 200, dense: 8 * 2000 ** 2 } as const;
const delimiters = (src: string): number => src.match(/[*_~]/g)?.length ?? 0;
const typed = (src: string): MdToken => ({ type: "text", raw: src, text: src });

type Budget = { left: number };

const lexable = (src: string, budget: Budget): boolean => {
    if (delimiters(src) <= INLINE.few) return true;
    if (src.length > INLINE.short || src.length ** 2 > budget.left) return false;
    budget.left -= src.length ** 2;
    return true;
};

// Block lexing queues each block's inline run with the array its tokens go in.
type MarkedLexer = {
    tokens: MdToken[];
    inlineQueue: { src: string; tokens: MdToken[] }[];
    blockTokens: (src: string, tokens: MdToken[]) => MdToken[];
    inlineTokens: (src: string, tokens: MdToken[]) => MdToken[];
};

// The vendored `marked` is untyped JavaScript whose inferred types are wrong (`never[]`).
const isMarkedLexer = (lexer: object): lexer is MarkedLexer =>
    "tokens" in lexer &&
    Array.isArray(lexer.tokens) &&
    "inlineQueue" in lexer &&
    Array.isArray(lexer.inlineQueue) &&
    "blockTokens" in lexer &&
    typeof lexer.blockTokens === "function" &&
    "inlineTokens" in lexer &&
    typeof lexer.inlineTokens === "function";

const markedLexer = (): MarkedLexer => {
    const lexer = new Lexer({ gfm: true });
    invariant(isMarkedLexer(lexer), "the vendored marked's Lexer lacks what this module drives");
    return lexer;
};

const ALERT = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*\n?/i;

const alertMarker = (quote: MdToken) => {
    const first = quote.tokens?.[0];
    const marker = first?.type === "paragraph" ? ALERT.exec(first.text ?? "") : null;
    return first && marker ? { first, marker } : null;
};

// `marked` keeps an alert's marker as text and a line break; null when it lexed the marker as anything else, such as a link.
const dropMarker = (tokens: readonly MdToken[], n: number): MdToken[] | null => {
    if (n <= 0) return [...tokens];
    const [t, ...rest] = tokens;
    if (!t || !(t.type === "br" || (t.type === "text" && t.text === t.raw))) return null;
    const raw = t.raw ?? "";
    if (raw.length <= n) return dropMarker(rest, n - raw.length);
    return t.type === "text" ? [{ ...t, raw: raw.slice(n), text: raw.slice(n) }, ...rest] : null;
};

// At lexing, so rendering lexes nothing.
const markAlerts = (tokens: readonly MdToken[], budget: Budget): void => tokens.forEach((t) => markAlert(t, budget));

// In reading order, the order the alerts spend `budget` in.
const markAlert = (t: MdToken, budget: Budget): void => {
    if (t.type === "list") t.items?.forEach((item) => markAlerts(item.tokens ?? [], budget));
    if (t.type !== "blockquote") return;
    const found = alertMarker(t);
    if (found) {
        const { first, marker } = found;
        const rest = (first.text ?? "").slice(marker[0].length);
        const lead = dropMarker(first.tokens ?? [], marker[0].length) ?? (lexable(rest, budget) ? markedLexer().inlineTokens(rest, []) : [typed(rest)]);
        t.alert = { kind: marker[1].toUpperCase(), lead: rest.trim() ? lead : null };
    }
    markAlerts(t.tokens ?? [], budget);
};

// `marked`'s own `lex`, but a run `lexable` refuses stays as typed.
const lexBlocks = (body: string): MdToken[] => {
    const lexer = markedLexer();
    lexer.blockTokens(body.replace(/\r\n|\r/g, "\n"), lexer.tokens);
    const budget = { left: INLINE.dense };
    // Lexing a run inline queues nothing more: only block lexing does.
    lexer.inlineQueue.forEach(({ src, tokens }) => {
        if (lexable(src, budget)) lexer.inlineTokens(src, tokens);
        else tokens.push(typed(src));
    });
    const tokens = lexer.tokens.filter((t) => t.type !== "space");
    markAlerts(tokens, budget);
    return tokens;
};

// Least recently used first: the layout, the board and the panel each ask for the same description.
const lexed = new Map<string, MdToken[]>();
const KEPT = 4;

const asTyped = (body: string): MdToken[] => (body.trim() ? [{ type: "paragraph", text: body, tokens: [{ type: "text", text: body }] }] : []);

/**
 * All of it: GitHub keeps a description to 65,536 characters. `marked` recurses once per nested quote, so thousands of
 * `>` overflow the stack: such a description shows as plain text. Callers share the tokens and only read them.
 */
export const lexMarkdown = (body: string): MdToken[] => {
    const tokens = lexed.get(body) ?? attempt(() => lexBlocks(body))[1] ?? asTyped(body);
    lexed.delete(body);
    lexed.set(body, tokens);
    if (lexed.size > KEPT) {
        const [oldest] = lexed.keys();
        lexed.delete(oldest);
    }
    return tokens;
};
