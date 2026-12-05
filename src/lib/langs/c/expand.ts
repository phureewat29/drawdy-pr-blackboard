/**
 * What a macro's use may write: a bound on the identifiers its expansion can hold, every definition read of each
 * macro taken at once. Those are the identifiers of its arguments and of the bodies of every macro it reaches; a
 * token pasting (`a ## _ ## b`) may also write any name made of its literal pieces with, for each parameter, a token
 * of the arguments or of those bodies (`STUB(foo, get)` writes `foo_get`).
 */

import { reachable } from "../../core/lists.ts";
import { memoize, range } from "../../../vendor/es-toolkit.ts";
import { SPLICE, type Macro } from "./preproc.ts";

type Lookup = (name: string) => readonly Macro[] | undefined;

/** A token pasting: its pieces in order, a literal or null for a parameter's token. */
type Template = (string | null)[];
type Reach = { names: Set<string>; templates: Template[]; numbers: Set<string> };
/** `tokens`: what a pasting's parameter may take. */
export type Writes = { names: Set<string>; reaches: Set<Reach>; tokens: Set<string> };

/** Comments (dropped), strings and characters whole, identifiers, numbers, `##`, `#`, `->`, `...`, and single punctuation; a splice is space. */
const TOKEN = new RegExp(String.raw`${SPLICE}|\/\*[\s\S]*?\*\/|\/\/(?:${SPLICE}|[^\n])*|"(?:${SPLICE}|\\[\s\S]|[^"\\\n])*"?|'(?:${SPLICE}|\\[\s\S]|[^'\\\n])*'?|[A-Za-z_]\w*|\.?\d(?:[eEpP][+-]|[\w.])*|##|#|->|\.\.\.|\S`, "g");

export const IDENT = /^[A-Za-z_]\w*$/;
const NUMBER = /^\.?\d/;

/** Words before a name and its `(` that make a call of it, not a declarator. */
const CALLERS = new Set(["return", "case", "sizeof", "else", "do", "goto", "typeof", "__typeof__", "_Alignof", "alignof", "defined"]);

/** Words before a `(` that make no call: C's keywords and the attribute words. */
export const KEYWORDS = new Set(["if", "while", "for", "switch", "return", "sizeof", "do", "else", "case", "default", "goto", "break", "continue", "typeof", "typeof_unqual", "alignof", "_Alignof", "_Generic", "_Static_assert", "static_assert", "asm", "void", "char", "short", "int", "long", "float", "double", "signed", "unsigned", "const", "volatile", "restrict", "struct", "union", "enum", "static", "extern", "register", "auto", "inline", "_Bool", "bool", "_Atomic", "_Alignas", "alignas", "_Noreturn", "_Thread_local", "thread_local", "defined"]);

/** Words whose parenthesized list is an attribute, an alignment or an asm label: a name after it is a declarator's. */
export const ATTRIBUTES = new Set(["__attribute__", "__attribute", "__declspec", "_Alignas", "alignas", "__asm__", "__asm", "asm"]);

/** `__attribute__((unused))`, `__declspec(noinline)`. */
const closesAttribute = (toks: readonly string[], close: number): boolean => {
    let depth = 0;
    // hot path: a one-pass backward scanner from each `)` before a parameter of every macro body, its depth the state.
    for (let k = close; k >= 0; k--) {
        if (toks[k] === ")") depth++;
        if (toks[k] === "(" && --depth === 0) return ATTRIBUTES.has(toks[k - 1]) || (toks[k - 1] === "(" && ATTRIBUTES.has(toks[k - 2]));
    }
    return false;
};

/**
 * Whether a name in a token stream is called, `f(…)` after an operator or a bracket, and so declares nothing: a
 * declarator's name follows a type, a `*` or an attribute (`__attribute__((unused)) f(void)`,
 * `[[maybe_unused]] f(void)`); one that starts the stream follows whatever comes before it.
 */
export const called = (toks: readonly string[], i: number): boolean => {
    if (i === 0 || toks[i + 1] !== "(") return false;
    const before = toks[i - 1];
    return !(before === "*" || (IDENT.test(before) && !CALLERS.has(before)) || (before === ")" && closesAttribute(toks, i - 1)) || (before === "]" && toks[i - 2] === "]"));
};

/** Where an attribute, alignment or asm label starting at `i` ends (`__attribute__((…))`, `[[…]]`), or -1. */
const attributeEnd = (toks: readonly string[], i: number): number => {
    if (ATTRIBUTES.has(toks[i]) && toks[i + 1] === "(") return argumentsAt(toks, i + 1)?.end ?? toks.length;
    if (toks[i] !== "[" || toks[i + 1] !== "[") return -1;
    const close = toks.findIndex((t, k) => k > i + 1 && t === "]" && toks[k - 1] === "]");
    return close < 0 ? toks.length : close + 1;
};

export const attributeSplit = (text: string): { outside: string[]; inside: string[] } => {
    const toks = tokens(text);
    const outside: string[] = [];
    const inside: string[] = [];
    // hot path: a one-pass cursor that skips each attribute whole.
    for (let i = 0; i < toks.length; i++) {
        const end = attributeEnd(toks, i);
        if (end >= 0) {
            inside.push(...toks.slice(i + 1, end).filter((t) => IDENT.test(t)));
            i = end - 1;
            continue;
        }
        if (IDENT.test(toks[i])) outside.push(toks[i]);
    }
    return { outside, inside };
};

/** Words that make a parenthesized list a declaration's parameters, not a call's arguments. */
const TYPE_WORDS = new Set(["void", "char", "short", "int", "long", "float", "double", "signed", "unsigned", "const", "volatile", "restrict", "struct", "union", "enum", "_Bool", "bool", "register", "_Complex", "_Atomic", "..."]);

const declaresParameter = (toks: readonly string[], [a, b]: [number, number]): boolean => {
    const p = toks.slice(a, b);
    return TYPE_WORDS.has(p[0]) || (IDENT.test(p[0]) && !CALLERS.has(p[0]) && (IDENT.test(p[1] ?? "") || p[1] === "*"));
};

/** Whether tokens `from` to `to` hold a declarator, `helper(void)`, `helper(size_t n, char *s)`, not a call (`f(key, (int)n)`). */
const holdsDeclarator = (toks: readonly string[], from: number, to: number): boolean =>
    range(from, to).some((i) => {
        if (!IDENT.test(toks[i]) || toks[i + 1] !== "(" || CALLERS.has(toks[i]) || ATTRIBUTES.has(toks[i])) return false;
        const params = argumentsAt(toks, i + 1)?.args ?? [];
        return params.length > 0 && params.every((p) => declaresParameter(toks, p));
    });

export const tokenize = (text: string, from = 0, to = text.length): { tok: string; at: number }[] => {
    const out: { tok: string; at: number }[] = [];
    TOKEN.lastIndex = from;
    // hot path: a one-pass scanner every text read passes through. exec, not matchAll: matchAll copies the pattern on each call, 1.8 times slower over a corpus's lines.
    for (let m = TOKEN.exec(text); m && m.index < to; m = TOKEN.exec(text)) if (!m[0].startsWith("/*") && !m[0].startsWith("//") && !/^\\\s/.test(m[0])) out.push({ tok: m[0], at: m.index });
    return out;
};

export const tokens = (text: string, from = 0, to = text.length): string[] => tokenize(text, from, to).map((t) => t.tok);

/** Where a parenthesized argument list starting at `open` (a `(`) ends, and its arguments as token ranges; null when it doesn't close. */
export const argumentsAt = (toks: readonly string[], open: number): { args: [number, number][]; end: number } | null => {
    const args: [number, number][] = [];
    let depth = 0;
    let start = open + 1;
    // hot path: a one-pass state machine over every call's tokens: the depth, and where the argument being read starts.
    for (let i = open; i < toks.length; i++) {
        switch (toks[i]) {
            case "(":
            case "[":
            case "{":
                depth++;
                break;
            case ")":
            case "]":
            case "}":
                if (--depth !== 0) break;
                if (i > open + 1 || args.length > 0) args.push([start, i]);
                return { args, end: i + 1 };
            case ",":
                if (depth !== 1) break;
                args.push([start, i]);
                start = i + 1;
        }
    }
    return null;
};

/** Words before a parenthesized list that make no definition. */
const NOT_DEFINED = new Set(["if", "while", "for", "switch", "return", "sizeof", "case", "do", "else", "_Alignof", "alignof", "typeof", "__typeof__", "_Generic", "__attribute__", "__attribute", "__declspec", "__asm__", "__asm", "asm", "_Static_assert", "static_assert"]);

/** Past the parentheses and whole lists after a pointer's name: `(*f)(int) {`. */
const pastLists = (toks: readonly string[], from: number, end: (open: number) => number): number => {
    let j = from;
    // hot path: a one-pass cursor; each list is skipped whole.
    while (toks[j] === ")" || toks[j] === "(") j = toks[j] === "(" ? end(j) : j + 1;
    return j;
};

export const shapesIn = (toks: readonly string[]): string[] => {
    const end = (open: number) => argumentsAt(toks, open)?.end ?? toks.length;
    const opens = (j: number) => toks[j] === "{" || (IDENT.test(toks[j] ?? "") && !NOT_DEFINED.has(toks[j]));
    const shapedAt = (tok: string, i: number): string[] => {
        if (!IDENT.test(tok) || NOT_DEFINED.has(tok)) return [];
        if (toks[i + 1] !== "(") return toks[i - 1] === "(" && toks[i + 1] === ")" && toks[i + 2] === "(" && opens(end(i + 2)) ? [tok] : [];
        const close = end(i + 1);
        const pointer = toks[i - 1] === "*";
        // A macro's use read as a declarator, `FN(helper)(void) {`, may define any name of its arguments.
        if (!pointer && toks[close] === "(") return opens(end(close)) ? toks.slice(i, close).filter((t) => IDENT.test(t)) : [];
        return opens(pointer ? pastLists(toks, close, end) : close) ? [tok] : [];
    };
    return toks.flatMap(shapedAt);
};

/** Words before a name that make it no declarator: it is returned, a case's, a tag's, or an operand. */
const NOT_DECLARED_AFTER = new Set([...CALLERS, "struct", "union", "enum"]);

/** It ends a cycle of macros. The tests and the corpus hand a parameter on once at most; four is an assumption. */
const DECLARATOR_DEPTH = 4;

/** Read once for each set of macros a lookup sees, per macro and depth. */
const declaring = memoize((_: Lookup) => memoize((_: Macro) => new Map<number, Set<number>>(), { cache: new WeakMap() }), { cache: new WeakMap() });

/**
 * The parameters a macro's body writes as a declarator, by their place in its list: one after a type (`int sig`,
 * `T name`) or an attribute, or before a `{` (`DEF(sig) int sig { … }`), or handed on to such a parameter of another
 * macro (`#define WRAP(x) DEF(x)`). Past DECLARATOR_DEPTH macros deep, every parameter may be one.
 */
const declaratorParams = (m: Macro, lookup: Lookup, depth = 0): Set<number> => {
    const byDepth = declaring(lookup)(m);
    const hit = byDepth.get(depth);
    if (hit) return hit;
    if (!m.params) return new Set();
    if (depth > DECLARATOR_DEPTH) return new Set(m.params.keys());
    const index = new Map(m.params.map((p, i) => [p, i]));
    const toks = tokens(m.body);
    const declares = (i: number): boolean => {
        const before = toks[i - 1] ?? "";
        return toks[i + 1] === "{" || (IDENT.test(before) && !NOT_DECLARED_AFTER.has(before)) || (before === ")" && closesAttribute(toks, i - 1));
    };
    const handedOn = (i: number, t: string): number[] => {
        if (toks[i + 1] !== "(" || !IDENT.test(t) || index.has(t)) return [];
        const call = argumentsAt(toks, i + 1);
        const inners = (lookup(t) ?? []).filter((inner) => inner !== m);
        return inners.flatMap((inner) => [...declaratorParams(inner, lookup, depth + 1)].flatMap((j) => {
            const [a, b] = call?.args[j] ?? [0, 0];
            return toks.slice(a, b).flatMap((x) => index.get(x) ?? []);
        }));
    };
    const out = new Set([...toks.entries()].flatMap(([i, t]) => {
        const k = index.get(t);
        return [...(k !== undefined && declares(i) ? [k] : []), ...handedOn(i, t)];
    }));
    byDepth.set(depth, out);
    return out;
};

/** A variadic macro's last parameter takes every argument from its place on. */
const takes = (m: Macro, k: number, index: number): boolean => index === k || (m.variadic && k === (m.params?.length ?? 0) - 1 && index > k);

export const declaresArgument = (name: string, index: number, lookup: Lookup): boolean => (lookup(name) ?? []).some((m) => [...declaratorParams(m, lookup)].some((k) => takes(m, k, index)));

/** An argument given where a definition writes a declarator declares every name in it. */
const declaredBy = (toks: readonly string[], at: number, lookup: Lookup): string[] => {
    if (toks[at + 1] !== "(") return [];
    const call = argumentsAt(toks, at + 1);
    if (!call) return [];
    const namesTakenBy = (m: Macro, k: number): string[] =>
        call.args.filter((_, i) => takes(m, k, i)).flatMap(([a, b]) => toks.slice(a, b).filter((x) => IDENT.test(x)));
    return (lookup(toks[at]) ?? []).flatMap((m) => [...declaratorParams(m, lookup)].flatMap((k) => namesTakenBy(m, k)));
};

/** Every macro a name reaches through the definitions a lookup gives, each body read once. */
export type Reacher = ((name: string) => Reach) & { lookup: Lookup };

export const reacher = (lookup: Lookup): Reacher => {
    /** `leads`: the names written that the lookup defines, which the reach goes on to. */
    const readBody = memoize((m: Macro): { names: string[]; leads: string[]; templates: Template[]; numbers: string[] } => {
        const toks = tokens(m.body);
        const params = new Set(m.params ?? []);
        const chain = (k: number): Template => {
            const piece = params.has(toks[k]) || toks[k] === "__VA_ARGS__" ? null : toks[k];
            return toks[k + 1] !== "##" || k + 2 >= toks.length ? [piece] : [piece, ...chain(k + 2)];
        };
        // A stringified parameter writes no name, and starts no pasting.
        const stringified = (k: number) => toks[k - 1] === "#" && params.has(toks[k]);
        const own = (t: string) => IDENT.test(t) && !params.has(t);
        const names = toks.filter((t, i) => own(t) && (!called(toks, i) || lookup(t)));
        // A pasting's chain, read once from its first piece.
        const templates = range(toks.length)
            .filter((i) => toks[i + 1] === "##" && toks[i - 1] !== "##" && !stringified(i))
            .map(chain);
        // A definition the body writes (`static int __attribute__((unused)) f(void) { … }`), or a macro it uses does (`#define STUB DEF(helper(void))`).
        const shaped = new Set([...shapesIn(toks), ...toks.flatMap((t, i) => (own(t) ? declaredBy(toks, i, lookup) : []))]);
        const written = [...names, ...[...shaped].filter((n) => !params.has(n))];
        return { names: written, leads: written.filter((n) => lookup(n)), templates, numbers: toks.filter((t) => NUMBER.test(t)) };
    });
    const bodiesOf = (name: string) => (lookup(name) ?? []).map(readBody);
    const reach = memoize((start: string): Reach => {
        const met = reachable([start], (name) => bodiesOf(name).flatMap((b) => b.leads));
        const bodies = met.flatMap(bodiesOf);
        return { names: new Set(bodies.flatMap((b) => b.names)), templates: bodies.flatMap((b) => b.templates), numbers: new Set(bodies.flatMap((b) => b.numbers)) };
    });
    return Object.assign(reach, { lookup });
};

export const emptyWrites = (): Writes => ({ names: new Set(), reaches: new Set(), tokens: new Set() });

/**
 * What a use may write, added to `into`: `use` its tokens (a macro's name, then its arguments), `reach` the bodies
 * its macros reach. The macro's own name is written only where a body it reaches writes it again: in a build that
 * leaves it undefined it stands for itself, as the tree reads. An argument holding a declarator
 * (`DEF(helper(void))`), or given where the body writes a declarator, writes every name in it.
 */
export const writesOf = (use: readonly string[], reach: Reacher, into: Writes = emptyWrites()): Writes => {
    if (use[1] === "(") {
        (argumentsAt(use, 1)?.args ?? [])
            .filter(([a, b]) => holdsDeclarator(use, a, b))
            .flatMap(([a, b]) => use.slice(a, b).filter((t) => IDENT.test(t)))
            .forEach((t) => into.names.add(t));
        declaredBy(use, 0, reach.lookup).forEach((x) => {
            into.names.add(x);
            into.tokens.add(x);
        });
    }
    use.forEach((_, i) => tokenWrites(use, i, reach, into));
    return into;
};

const tokenWrites = (use: readonly string[], i: number, reach: Reacher, into: Writes): void => {
    const t = use[i];
    if (NUMBER.test(t)) into.tokens.add(t);
    if (!IDENT.test(t)) return;
    if (i > 0 && (!called(use, i) || reach.lookup(t))) into.names.add(t);
    if (i > 0) into.tokens.add(t);
    const r = reach(t);
    if (into.reaches.has(r)) return;
    into.reaches.add(r);
    r.names.forEach((n) => {
        into.names.add(n);
        into.tokens.add(n);
    });
    r.numbers.forEach((n) => into.tokens.add(n));
};

/**
 * What a macro's name called alone may write, added to `into`. An alias (`FREE(p)` for `#define FREE jv_mem_free`)
 * calls the name it stands for, which it doesn't declare; a name that comes round again stops, as the preprocessor
 * stops there.
 */
export const calledWrites = (name: string, reach: Reacher, into: Writes = emptyWrites()): Writes => {
    const seen = new Set<string>();
    const follow = (n: string): void => {
        seen.add(n);
        const alias = (reach.lookup(n) ?? []).map((m) => m.body.trim());
        if (alias.length === 0 || !alias.every((b) => IDENT.test(b))) writesOf([n], reach, into);
        // Seen is asked at each name in turn: following one may reach the next.
        else
            alias.forEach((b) => {
                if (reach.lookup(b) && !seen.has(b)) follow(b);
            });
    };
    follow(name);
    return into;
};

/**
 * What the macro use at `i` may write, added to `into`. A function-like macro's name alone writes nothing, as it
 * expands only before a `(`; an argument list that never closes takes every token after it.
 */
export const useWrites = (toks: readonly string[], i: number, reach: Reacher, into: Writes): void => {
    const defs = reach.lookup(toks[i]);
    if (!defs || toks[i - 1] === "." || toks[i - 1] === "->") return;
    const withArgs = toks[i + 1] === "(" && defs.some((m) => m.params);
    if (!withArgs && defs.every((m) => m.params)) return;
    const end = withArgs ? (argumentsAt(toks, i + 1)?.end ?? toks.length) : i + 1;
    if (end === i + 1 && called(toks, i)) calledWrites(toks[i], reach, into);
    else writesOf(toks.slice(i, end), reach, into);
};

/** Whether a name splits into a pasting's pieces: each literal as written, each parameter a token given (or none). */
const pastes = (t: Template, name: string, given: Set<string>): boolean => {
    const tried = new Set<string>();
    const fit = (k: number, at: number): boolean => {
        if (k === t.length) return at === name.length;
        const key = `${k}:${at}`;
        if (tried.has(key)) return false;
        tried.add(key);
        const piece = t[k];
        if (piece !== null) return name.startsWith(piece, at) && fit(k + 1, at + piece.length);
        return range(at, name.length + 1).some((end) => (end === at || given.has(name.slice(at, end))) && fit(k + 1, end));
    };
    return fit(0, 0);
};

export const mayWrite = (w: Writes, name: string): boolean => w.names.has(name) || [...w.reaches].some((r) => r.templates.some((t) => pastes(t, name, w.tokens)));
