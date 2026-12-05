/**
 * What C's preprocessor reads, from a file's text alone: the grammar reads `#ifdef __cplusplus` / `extern "C" {` /
 * `#endif` as a block holding the rest of the header. Directives are read outside comments and strings, `%:` and
 * `??=` spelled too, lines spliced as GCC and clang splice them.
 */

import { reachable } from "../../core/lists.ts";
import { lookup } from "../../core/maps.ts";
import { closingParen, lineAt, lineStartsOf, stripComments } from "../../core/text.ts";

/** A line splice: a backslash, then spaces (which GCC and clang allow), then the line's end. */
export const SPLICE = String.raw`\\[ \t\v\f]*\r?\n`;
const SPLICES = new RegExp(SPLICE, "g");

/**
 * A directive with the lines it continues, a comment, a string or a character, each one token, so nothing inside one
 * reads as a directive. A `#` may follow comments at its line's start, the first begun on a line before.
 */
const TOKENS = new RegExp(String.raw`^[ \t]*(?:\/\*(?:[^*]|\*(?!\/))*\*\/[ \t]*)*(?:#|%:|\?\?=)(?:[ \t]|${SPLICE})*((?:\w|${SPLICE})*)((?:${SPLICE}|[^\n])*)|\/\/(?:${SPLICE}|[^\n])*|\/\*[\s\S]*?(?:\*\/|$)|"(?:${SPLICE}|\\[\s\S]|[^"\\\n])*"?|'(?:${SPLICE}|\\[\s\S]|[^'\\\n])*'?`, "gm");

export const OPENS_CONDITIONAL = /^if(?:n?def)?$/;
export const NEXT_BRANCH = /^(?:elif(?:n?def)?|else)$/;
export const INCLUDES = /^(?:include|include_next|import)$/;


type Directive = { name: string; rest: string; start: number; end: number };

/** A conditional's branch: its opening directive's offset, which branch (0 the `#if`, then each `#elif` and the `#else`), and the conditions up to it. */
export type Branch = { at: number; index: number; dead: boolean; conds: string };

/** An include: the path it names; a computed one (`#include RAX_MALLOC_INCLUDE`) names none and gives its macro. */
export type Include = { spec: string; angle: boolean; start: number; line: number; macro?: string };

/** `file`: the file or build file that wrote it. */
export type Macro = { name: string; params: string[] | null; variadic: boolean; body: string; start: number; file?: string };

export type Preproc = {
    directives: Directive[];
    /** The branches open at an offset, outermost first, a header's include guard left out. */
    branchesAt: (offset: number) => Branch[];
    includes: Include[];
    macros: Macro[];
    /** Every name a `#define` or `#undef` names, or a pragma makes weak or renames. */
    macroNames: Set<string>;
    /** Where a pragma restores a macro (`pop_macro`), as a directive or the `_Pragma` operator. */
    pops: number[];
    guard: string | null;
    /** More `#endif`s than `#if`s, or one left open. */
    unbalanced: boolean;
};

/** `params` as written between the parentheses; null for an object-like macro. */
export const macroOf = (name: string, params: string | null, body: string, start: number, file?: string): Macro => {
    const list = params === null ? null : params.split(",").map((p) => p.trim()).filter(Boolean);
    return {
        name,
        params: list && list.map((p) => (p === "..." ? "__VA_ARGS__" : p.replace(/\.\.\.$/, ""))),
        variadic: !!list?.at(-1)?.endsWith("..."),
        body,
        start,
        file,
    };
};

export const macroText = (m: Macro): string => `${m.name}(${m.params?.join(",") ?? ""})=${m.body}`;

/** Two definitions are one where the same file writes the same text. */
export const definitionKey = (m: Macro): string => `${m.file}\n${macroText(m)}`;

const clean = (rest: string): string => rest.replace(SPLICES, "").replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/.*$/, "").trim();

/** A conditional's condition, written one way: `#ifdef X` as `defined(X)`, spaces dropped. */
const condition = (d: Directive): string => {
    const rest = d.rest.replace(/\s+/g, "").replace(/defined([A-Za-z_]\w*)/g, "defined($1)");
    if (d.name === "ifdef" || d.name === "elifdef") return `defined(${rest})`;
    if (d.name === "ifndef" || d.name === "elifndef") return `!defined(${rest})`;
    return d.name === "else" ? "else" : rest;
};

const MAX = 2n ** 63n - 1n;
const MIN = -(2n ** 63n);
const bool = (c: boolean) => (c ? 1n : 0n);
const truthy = (v: bigint | null) => v !== null && v !== 0n;

type Op = (a: bigint, b: bigint) => bigint | null;
const shift = (op: Op): Op => (a, b) => (b < 0n || b > 62n || a < 0n ? null : op(a, b));

/** The binary operators, tightest first. */
const LEVELS: ReadonlyMap<string, Op>[] = [
    new Map<string, Op>([["*", (a, b) => a * b], ["/", (a, b) => (b === 0n ? null : a / b)], ["%", (a, b) => (b === 0n ? null : a % b)]]),
    new Map<string, Op>([["+", (a, b) => a + b], ["-", (a, b) => a - b]]),
    new Map<string, Op>([["<<", shift((a, b) => a << b)], [">>", shift((a, b) => a >> b)]]),
    new Map<string, Op>([["<", (a, b) => bool(a < b)], [">", (a, b) => bool(a > b)], ["<=", (a, b) => bool(a <= b)], [">=", (a, b) => bool(a >= b)]]),
    new Map<string, Op>([["==", (a, b) => bool(a === b)], ["!=", (a, b) => bool(a !== b)]]),
    new Map<string, Op>([["&", (a, b) => a & b]]),
    new Map<string, Op>([["^", (a, b) => a ^ b]]),
    new Map<string, Op>([["|", (a, b) => a | b]]),
];
const UNARY = new Map<string, (v: bigint) => bigint>([["!", (v) => bool(v === 0n)], ["~", (v) => ~v], ["-", (v) => -v], ["+", (v) => v]]);

// `&&` and `||` with an unknown side: the other alone may decide.
type Join = (a: bigint | null, b: bigint | null) => bigint | null;
const and: Join = (a, b) => {
    if (a === 0n || b === 0n) return 0n;
    return a === null || b === null ? null : 1n;
};
const or: Join = (a, b) => {
    if (truthy(a) || truthy(b)) return 1n;
    return a === null || b === null ? null : 0n;
};

const NUMBER = /^(?:0[xX]([0-9a-fA-F]+)|0[bB]([01]+)|(\d+))([lLzZ]*)$/;
/** A literal's value; undefined for an octal one with an 8 or a 9. */
const literal = ([, hex, bin, dec]: RegExpExecArray): bigint | undefined => {
    if (hex !== undefined) return BigInt(`0x${hex}`);
    if (bin !== undefined) return BigInt(`0b${bin}`);
    if (!/^0\d/.test(dec)) return BigInt(dec);
    return /[89]/.test(dec) ? undefined : BigInt(`0o${dec.slice(1)}`);
};

/** Tokens that aren't a constant expression: the condition is unknown whatever its names. */
const NOT_CONSTANT = Symbol("not constant");
type Value = bigint | null | typeof NOT_CONSTANT;

const fit = (v: bigint | null): Value => (v !== null && (v > MAX || v < MIN) ? NOT_CONSTANT : v);
const apply = (op: Op, a: bigint | null, b: Value): Value => {
    if (b === NOT_CONSTANT) return b;
    return a === null || b === null ? null : fit(op(a, b));
};

type Parsed = { value: Value; next: number };
type Level = (toks: readonly string[], i: number) => Parsed;

const NOT_PARSED = (next: number): Parsed => ({ value: NOT_CONSTANT, next });

/** `defined X` or `defined(X)`, from the token after `defined`: unknown, as the command line may define X. */
const definedAt = (toks: readonly string[], i: number): Parsed => {
    const paren = toks[i] === "(";
    const after = (paren ? i + 1 : i) + 1;
    if (!paren) return { value: null, next: after };
    return toks[after] === ")" ? { value: null, next: after + 1 } : NOT_PARSED(after);
};

/** A name, and a call's arguments after it: unknown. */
const nameAt = (toks: readonly string[], i: number): Parsed => {
    if (toks[i] !== "(") return { value: null, next: i };
    const end = closingParen(toks, i);
    return end < 0 ? NOT_PARSED(toks.length) : { value: null, next: end + 1 };
};

const primary: Level = (toks, i) => {
    const t = toks[i];
    if (t === undefined) return NOT_PARSED(i + 1);
    if (t === "(") {
        const inner = ternary(toks, i + 1);
        return inner.value !== NOT_CONSTANT && toks[inner.next] === ")" ? { value: inner.value, next: inner.next + 1 } : NOT_PARSED(inner.next);
    }
    if (t === "defined") return definedAt(toks, i + 1);
    if (/^[A-Za-z_]/.test(t)) return nameAt(toks, i + 1);
    const m = NUMBER.exec(t);
    const v = m ? literal(m) : undefined;
    return { value: v === undefined ? NOT_CONSTANT : fit(v), next: i + 1 };
};

const unary: Level = (toks, i) => {
    const op = UNARY.get(toks[i] ?? "");
    if (!op) return primary(toks, i);
    const operand = unary(toks, i + 1);
    const v = operand.value;
    return { value: v === null || v === NOT_CONSTANT ? v : fit(op(v)), next: operand.next };
};

/** The binary operators of a level and tighter, left to right. */
const binary = (level: number): Level => {
    if (level < 0) return unary;
    const tighter = binary(level - 1);
    const ops = LEVELS[level];
    return (toks, i) => {
        let left = tighter(toks, i);
        // hot path: a loop, so a run of thousands of operators (`1 * 1 * …`) can't overflow the stack as recursion would.
        for (let op = ops.get(toks[left.next] ?? ""); op && left.value !== NOT_CONSTANT; op = ops.get(toks[left.next] ?? "")) {
            const right = tighter(toks, left.next + 1);
            left = { value: apply(op, left.value, right.value), next: right.next };
        }
        return left;
    };
};

/** A chain of `word`s, left to right. */
const chain =
    (word: string, operand: Level, join: Join): Level =>
    (toks, i) => {
        let left = operand(toks, i);
        // hot path: a loop, so a chain of thousands of terms (`#if defined(A0) || …`) can't overflow the stack as recursion would.
        while (left.value !== NOT_CONSTANT && toks[left.next] === word) {
            const right = operand(toks, left.next + 1);
            left = { value: right.value === NOT_CONSTANT ? right.value : join(left.value, right.value), next: right.next };
        }
        return left;
    };

const ors = chain("||", chain("&&", binary(LEVELS.length - 1), and), or);

const ternary: Level = (toks, i) => {
    const c = ors(toks, i);
    if (c.value === NOT_CONSTANT || toks[c.next] !== "?") return c;
    const a = ternary(toks, c.next + 1);
    if (a.value === NOT_CONSTANT || toks[a.next] !== ":") return NOT_PARSED(a.next);
    const b = ternary(toks, a.next + 1);
    if (b.value === NOT_CONSTANT) return b;
    if (c.value !== null) return { value: c.value !== 0n ? a.value : b.value, next: b.next };
    return { value: a.value !== null && a.value === b.value ? a.value : null, next: b.next };
};

/**
 * A `#if` condition's value where its names don't decide it (`0`, `(0)`, `0L`, `0 && defined(X)`, `1 || X`), else
 * null. A name, and anything outside signed 64-bit arithmetic (an unsigned literal, an overflow), is unknown.
 */
const constantOf = (cond: string): bigint | null => {
    const toks = cond.match(/0[xX][0-9a-fA-F]+\w*|0[bB][01]+\w*|\d+\w*|'(?:\\.|[^'\\])*'|[A-Za-z_]\w*|&&|\|\||<<|>>|<=|>=|==|!=|\S/g) ?? [];
    const { value, next } = ternary(toks, 0);
    return value !== NOT_CONSTANT && next === toks.length ? value : null;
};

const WORDS = /[A-Za-z_]\w*/g;
const wordsOf = (text: string): string[] => [...text.matchAll(WORDS)].map((m) => m[0]);

type Named = { names: string[]; pops: boolean };

const pragmaOf = (text: string): Named => ({
    names: wordsOf(/^\s*(?:weak|redefine_extname)\s+([\s\S]*)$/.exec(text)?.[1] ?? ""),
    pops: /^\s*pop_macro\b/.test(text),
});

const namedBy = (d: Directive): Named => {
    if (d.name === "pragma") return pragmaOf(d.rest);
    const name = d.name === "define" || d.name === "undef" ? /^[A-Za-z_]\w*/.exec(d.rest)?.[0] : undefined;
    return { names: name ? [name] : [], pops: false };
};

type Span = { from: number; to: number; branch: Branch; depth: number };

const branchSpans = (directives: readonly Directive[], length: number): { spans: Span[]; unbalanced: boolean } => {
    const spans: Span[] = [];
    // Each open conditional's current branch: whether it can never be compiled, and whether an earlier one always is.
    const open: { at: number; index: number; from: number; dead: boolean; taken: boolean; conds: string[] }[] = [];
    const strays: Directive[] = [];
    const close = (top: (typeof open)[number], to: number, depth: number) => spans.push({ from: top.from, to, depth, branch: { at: top.at, index: top.index, dead: top.dead, conds: top.conds.join("\n") } });
    // hot path: a one-pass state machine over a file's directives, the open conditionals its state.
    for (const d of directives) {
        const value = d.name === "if" || d.name === "elif" ? constantOf(d.rest) : null;
        if (OPENS_CONDITIONAL.test(d.name)) {
            open.push({ at: d.start, index: 0, from: d.end, dead: value === 0n, taken: truthy(value), conds: [condition(d)] });
            continue;
        }
        const next = NEXT_BRANCH.test(d.name);
        if (!next && d.name !== "endif") continue;
        const top = open.pop();
        if (!top) {
            strays.push(d);
            continue;
        }
        close(top, d.start, open.length + 1);
        if (next) open.push({ at: top.at, index: top.index + 1, from: d.end, dead: top.taken || value === 0n, taken: top.taken || truthy(value), conds: [...top.conds, condition(d)] });
    }
    open.toReversed().forEach((top, k) => close(top, length, open.length - k));
    return { spans, unbalanced: strays.length > 0 || open.length > 0 };
};

const guardName = (d: Directive): string => {
    if (d.name === "ifndef") return d.rest;
    return d.name === "if" ? (/^!\s*defined\s*\(?\s*(\w+)\s*\)?$/.exec(d.rest)?.[1] ?? "") : "";
};

/** A header's include guard: one `#ifndef X` / `#define X` (or `#if !defined(X)`) holding every directive and all the code. */
const guardOf = (text: string, directives: readonly Directive[], spans: readonly Span[]): { at: number; name: string } | null => {
    const [first, def] = directives;
    const last = directives.at(-1);
    if (!first || !last) return null;
    const name = guardName(first);
    const blank = (from: number, to: number) => stripComments(text.slice(from, to)).trim() === "";
    if (!name || def?.name !== "define" || def.rest.split(/\s+/)[0] !== name || last.name !== "endif" || !blank(0, first.start) || !blank(last.end, text.length)) return null;
    const span = spans.find((s) => s.branch.at === first.start && s.branch.index === 0);
    return span?.to === last.start ? { at: first.start, name } : null;
};

/** The parts of `[from, to)` outside the spans (each starting inside it, sorted by start, maybe overlapping): the code around directives. */
export const spansOutside = (skip: readonly { start: number; end: number }[], from: number, to: number): [number, number][] => {
    const out: [number, number][] = [];
    const end = skip.reduce((at, s) => {
        if (s.start > at) out.push([at, s.start]);
        return Math.max(at, s.end);
    }, from);
    return end < to ? [...out, [end, to]] : out;
};

const HEADER_NAME = /^(?:"([^"]+)"|<([^>]+)>)/;
/** The header a text starts with (`"a.h"`, `<a.h>`); `whole`: nothing follows it. */
export const headerNameOf = (text: string): { spec: string; angle: boolean; whole: boolean } | null => {
    const m = HEADER_NAME.exec(text);
    return m ? { spec: m[1] ?? m[2], angle: m[2] !== undefined, whole: m[0].length === text.length } : null;
};

const includeOf = (d: Directive, line: number): Include => {
    // `#include_next` reads the next header of its name on the include path, which only the build knows.
    if (d.name === "include_next") return { spec: "", angle: true, start: d.start, line };
    const h = headerNameOf(d.rest);
    if (h) return { spec: h.spec, angle: h.angle, start: d.start, line };
    return { spec: "", angle: false, start: d.start, line, macro: /^([A-Za-z_]\w*)$/.exec(d.rest)?.[1] };
};

const defineOf = (d: Directive): Macro | null => {
    const m = /^([A-Za-z_]\w*)(\(([^)]*)\))?\s*([\s\S]*)$/.exec(d.rest);
    return m && macroOf(m[1], m[2] !== undefined ? m[3] : null, m[4], d.start);
};

/** The pragma operators, wherever written: `_Pragma("…")` and MSVC's `__pragma(…)`. */
const PRAGMA_OPERATORS = /\b_Pragma\s*\(\s*L?"((?:\\.|[^"\\])*)"\s*\)|\b__pragma\s*\(((?:[^()]|\([^()]*\))*)\)/g;

export const readPreproc = (text: string): Preproc => {
    const directives: Directive[] = [...text.matchAll(TOKENS)]
        .filter((m) => m[1] !== undefined)
        .map((m) => ({ name: m[1].replace(SPLICES, ""), rest: clean(m[2] ?? ""), start: m.index, end: m.index + m[0].length }));
    const starts = lineStartsOf(text);
    const { spans, unbalanced } = branchSpans(directives, text.length);
    const guard = unbalanced ? null : guardOf(text, directives, spans);
    const kept = spans.filter((s) => s.branch.at !== guard?.at).sort((a, b) => a.from - b.from);
    const branchesAt = (offset: number): Branch[] =>
        kept
            .filter((s) => s.from <= offset && offset < s.to)
            .sort((a, b) => a.depth - b.depth)
            .map((s) => s.branch);
    const includes = directives.filter((d) => INCLUDES.test(d.name)).map((d) => includeOf(d, lineAt(starts, d.start)));
    const macros = directives
        .filter((d) => d.name === "define")
        .map(defineOf)
        .filter((m) => m !== null);
    const operators = [...text.matchAll(PRAGMA_OPERATORS)].map((m) => ({ start: m.index, ...pragmaOf(m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2]) }));
    const named = [...directives.map((d) => ({ start: d.start, ...namedBy(d) })), ...operators];
    const macroNames = new Set(named.flatMap((n) => n.names));
    const pops = named.filter((n) => n.pops).map((n) => n.start);
    return { directives, branchesAt, includes, macros, macroNames, pops, guard: guard?.name ?? null, unbalanced };
};

/** Whether branches `inner` sit in every branch of `outer`: code under `inner` is compiled only when code under `outer` is. */
export const within = (inner: readonly Branch[], outer: readonly Branch[]): boolean => outer.length <= inner.length && outer.every((b, i) => inner[i].at === b.at && inner[i].index === b.index);

/** Names a condition reads that differ from one place to the next. */
const PLACE_NAMES = new Set(["__LINE__", "__COUNTER__", "__INCLUDE_LEVEL__"]);

/**
 * `within`, where a branch may also be another conditional's with the same conditions up to it (curl's
 * `#ifndef CURL_DISABLE_MIME` around a function and again around its call): so long as nothing between `from` and
 * `to` includes a header, restores a macro, or defines or undefines a name the conditions read (or one the macros
 * they read read, `defs` every definition visible), and none reads the place (`__LINE__`).
 */
export const withinAlike = (p: Preproc, inner: readonly Branch[], outer: readonly Branch[], from: number, to: number, defs: (name: string) => readonly Macro[] | undefined = () => undefined): boolean => {
    if (outer.length > inner.length) return false;
    const others = outer.flatMap((b, i) => (inner[i].at === b.at && inner[i].index === b.index ? [] : [[b, inner[i]] as const]));
    if (others.some(([b, c]) => c.index !== b.index || c.conds !== b.conds)) return false;
    const read = (text: string) => wordsOf(text).filter((n) => n !== "defined");
    const names = new Set(
        reachable(
            others.flatMap(([b]) => read(b.conds)),
            (n) => (defs(n) ?? []).flatMap((d) => read(d.body))
        )
    );
    if (names.size === 0 && outer.every((b, i) => inner[i].at === b.at)) return true;
    if ([...names].some((n) => PLACE_NAMES.has(n))) return false;
    const [lo, hi] = from < to ? [from, to] : [to, from];
    if (p.pops.some((o) => o > lo && o < hi)) return false;
    return !p.directives.some((d) => d.start > lo && d.start < hi && (INCLUDES.test(d.name) || ((d.name === "define" || d.name === "undef") && names.has(/^[A-Za-z_]\w*/.exec(d.rest)?.[0] ?? ""))));
};

type OpenCalls = readonly { callee: string; index: number }[];

/** How a bracket or a comma changes the calls open around the tokens after it: the callee, and which argument is being read. */
const CALL_STEPS = lookup<(open: OpenCalls, before: string) => OpenCalls>({
    "(": (open, before) => [...open, { callee: /^[A-Za-z_]/.test(before) ? before : "", index: 0 }],
    ")": (open) => open.slice(0, -1),
    ",": (open) => (open.length > 0 ? [...open.slice(0, -1), { ...open[open.length - 1], index: open[open.length - 1].index + 1 }] : open),
});

/** The calls open before token `to`, outermost first. */
const openCalls = (tokens: readonly string[], to: number): OpenCalls =>
    tokens.slice(0, to).reduce<OpenCalls>((open, token, k) => CALL_STEPS(token)?.(open, tokens[k - 1] ?? "") ?? open, []);

/** How many macros deep `passesArgument` follows an argument; past it, none hands it on. It ends a cycle of macros; the tests follow one once, the corpus none, so eight is an assumption. */
const PASSING_DEPTH = 8;

/**
 * Whether every definition of a macro hands its argument at `index` on as code: the parameter appears on its own (not
 * stringified, pasted, or after `.` or `->`) where each macro the body calls around it (`lookup`; a parameter called
 * is unknown) hands it on too.
 */
export const passesArgument = (defs: readonly Macro[], index: number, lookup: (macro: string) => readonly Macro[] | undefined = () => undefined, depth = 0): boolean =>
    depth <= PASSING_DEPTH &&
    defs.length > 0 &&
    defs.every((m) => {
        const params = m.params;
        if (!params) return false;
        const last = params.length - 1;
        const param = m.variadic && index >= last ? params[last] : params[index];
        if (!param) return false;
        const body = m.body.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/.*$/gm, " ");
        const tokens = [...body.matchAll(/[A-Za-z_]\w*|##|#|->|\.\.\.|\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\S/g)].map((t) => t[0]);
        return tokens.some((t, i) => {
            if (t !== param) return false;
            const before = tokens[i - 1];
            const after = tokens[i + 1];
            if (before === "#" || before === "##" || after === "##" || before === "." || before === "->") return false;
            return openCalls(tokens, i).every((c) => {
                if (params.includes(c.callee)) return false;
                const inner = lookup(c.callee);
                return !inner || passesArgument(inner, c.index, lookup, depth + 1);
            });
        });
    });
