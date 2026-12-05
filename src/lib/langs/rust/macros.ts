/** What a macro's tokens say: in the standard library's expression macros only calls of names the tokens don't bind count; other macros' tokens prove nothing. */

import { getOrMake } from "../../core/maps.ts";
import { child, closest, namedChildren, prevSibling, textOf, type Flat } from "../../engine/syntax.ts";
import { perTree } from "../../core/memo.ts";
import { wordSet } from "../../core/text.ts";

const EXPRESSION_MACROS = new Set([
    "println", "print", "eprintln", "eprint", "format", "format_args", "write", "writeln", "panic", "assert", "assert_eq", "assert_ne",
    "debug_assert", "debug_assert_eq", "debug_assert_ne", "vec", "matches", "dbg", "todo", "unimplemented", "unreachable",
]);

export const expressionMacro = (t: Flat, n: number): number => {
    const m = closest(t, t.parent[n], (x) => t.type[x] !== "token_tree");
    if (m < 0 || t.type[m] !== "macro_invocation") return -1;
    const name = child(t, m, "macro");
    return name >= 0 && EXPRESSION_MACROS.has(textOf(t, name)) ? m : -1;
};

export const opensCall = (t: Flat, n: number) => n >= 0 && t.type[n] === "token_tree" && t.text[t.start[n]] === "(";

/** Keywords a macro's tokens may hold as identifiers: none of them ends an operand. */
const KEYWORDS = wordSet("as async await break const continue dyn else enum extern fn for if impl in let loop match mod move mut pub ref return static struct trait type unsafe use where while yield box try macro");

/**
 * Whether a token ends an operand, so a `|` after it is a bitwise or. After anything else a `|` opens a closure's
 * parameters, so a case not foreseen binds its names and links nothing.
 */
const endsOperand = (t: Flat, prev: number): boolean => {
    if (prev < 0) return false;
    const ty = t.type[prev];
    const before = prevSibling(t, prev);
    if (ty === "identifier") return !KEYWORDS.has(textOf(t, prev)) && !(before >= 0 && t.type[before] === "'");
    if (ty === "token_tree") return t.text[t.start[prev]] === "(" || (t.text[t.start[prev]] === "[" && !(before >= 0 && t.type[before] === "#"));
    return ty === "?" || ty === "self" || ty === "super" || ty === "crate" || ty === "primitive_type" || ty.endsWith("_literal");
};

/** `matches` reads a pattern after the first comma; `arms` reads a `match`'s arms. */
type TreeMode = "expr" | "matches" | "pattern" | "arms";

const treeMode = (inPattern: boolean, arms: boolean, matches: boolean): TreeMode => {
    if (inPattern) return "pattern";
    if (arms) return "arms";
    return matches ? "matches" : "expr";
};

const boundByMacro = perTree((_: Flat) => new Map<number, Set<string>>());

/**
 * The names a macro's tokens bind, no uses anywhere in them: a closure's parameters (any name between two `|`, so an
 * operand of `a | b` too), a `let`, `for` or `match` arm's pattern, a named format argument (`path = p`), and all
 * `matches!` matches against. A token tree inside a pattern is all pattern: `|(_, v)|`, `if let Some(v) =`.
 */
export const macroBound = (t: Flat, macro: number): Set<string> => getOrMake(boundByMacro(t), macro, () => tokensBound(t, macro));

const tokensBound = (t: Flat, macro: number): Set<string> => {
    const bound = new Set<string>();
    // A `match`'s braces hold its arms: each arm's pattern runs to its `=>`, its body to a comma or past a braced block.
    const walk = (tree: number, mode: TreeMode) => {
        let pipes = 0;
        let binding = false;
        let commas = 0;
        let arm = mode === "arms";
        let armBody = false;
        let matchArms = false;
        // hot path: a state machine, one pass over a token tree carrying six flags from token to token.
        for (let c = t.first[tree], prev = -1, prev2 = -1; c >= 0; prev2 = prev, prev = c, c = t.next[c]) {
            const ty = t.type[c];
            const inPattern = mode === "pattern" || (mode === "matches" && commas > 0) || pipes % 2 === 1 || binding || arm;
            if (ty === "token_tree") {
                const matches = prev >= 0 && t.type[prev] === "!" && prev2 >= 0 && t.type[prev2] === "identifier" && textOf(t, prev2) === "matches";
                const braces = t.text[t.start[c]] === "{";
                const endsArms: boolean = matchArms && braces;
                walk(c, treeMode(inPattern, endsArms, matches));
                // A `match`'s arms end with its braces; an arm whose body is a block, with that block.
                matchArms &&= !endsArms;
                const endsBody: boolean = !endsArms && armBody && braces && prev >= 0 && t.type[prev] === "=>";
                arm ||= endsBody;
                armBody &&= !endsBody;
                continue;
            }
            // A `|` is a bitwise or right after an operand; anywhere else it opens a closure's parameters, or closes them.
            if (ty === "|" && (pipes % 2 === 1 || !endsOperand(t, prev))) pipes++;
            if (ty === ",") commas++;
            if (ty === "," && mode === "arms" && armBody) {
                armBody = false;
                arm = true;
            }
            if (ty === "let" || ty === "for") binding = true;
            if (ty === "=" || ty === ";" || (ty === "identifier" && binding && textOf(t, c) === "in")) binding = false;
            if (ty === "match") matchArms = true;
            if (ty === "=>" && mode === "arms") {
                arm = false;
                armBody = true;
            }
            if (ty !== "identifier") continue;
            const next = t.next[c];
            const named = next >= 0 && t.type[next] === "=" && !(t.next[next] >= 0 && t.type[t.next[next]] === "=");
            if (inPattern || named) bound.add(textOf(t, c));
        }
    };
    const tokens = namedChildren(t, macro).find((c) => t.type[c] === "token_tree");
    if (tokens !== undefined) walk(tokens, textOf(t, child(t, macro, "macro")) === "matches" ? "matches" : "expr");
    return bound;
};

/** `self`, or an identifier no token before it joins to another: `a.b.f(` and `a::b.f(` aren't read. */
export const loneReceiver = (t: Flat, n: number) => {
    if (n < 0 || !(t.type[n] === "self" || t.type[n] === "identifier")) return false;
    const before = prevSibling(t, n);
    return !(before >= 0 && !t.named[before] && (t.type[before] === "." || t.type[before] === "::"));
};
