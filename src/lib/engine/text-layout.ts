import { range, takeWhile } from "../../vendor/es-toolkit.ts";
import { afterSubtree, ancestors, lineOf, nodesWhere, type Flat } from "./syntax.ts";
import { perTree } from "../core/memo.ts";
import { bracketsBalance, expandTabs } from "../core/text.ts";

/** `declares`: how a declaration's first token reads (`fun`, `@Test`). */
export type TextLayout = { comments: ReadonlySet<string>; strings: ReadonlySet<string>; declares: RegExp };

/** The outermost comment nodes of a tree, in order. */
const commentsOf = (types: ReadonlySet<string>) => perTree((t: Flat): number[] => nodesWhere(t, (n) => types.has(t.type[n]) && !(t.parent[n] >= 0 && types.has(t.type[t.parent[n]]))));

/** Whether a comment sits on a line of its own, with no blank line between it and the code below starting at `below`. */
const joins = (t: Flat, c: number, below: number): boolean => {
    const between = t.text.slice(t.end[c], below);
    const line = t.text.lastIndexOf("\n", t.start[c] - 1) + 1;
    return !/\S/.test(between) && (between.match(/\n/g) ?? []).length <= 1 && !/\S/.test(t.text.slice(line, t.start[c]));
};

/**
 * Where the comments right above an offset start, read in the text: for a grammar whose tree puts a comment inside the
 * declaration before it, or gives doc comments a type of their own.
 */
export const docAbove = (types: ReadonlySet<string>) => {
    const comments = commentsOf(types);
    return (t: Flat, at: number): number => {
        const list = comments(t);
        // Comments don't overlap, so their ends rise with their starts: the last to end by `at` is the nearest above it.
        const nearest = list.findLastIndex((c) => t.end[c] <= at);
        const below = (m: number) => (m === nearest ? at : t.start[list[m + 1]]);
        const loose = list.findLastIndex((c, m) => m <= nearest && !joins(t, c, below(m)));
        return loose < nearest ? t.start[list[loose + 1]] : at;
    };
};

/**
 * Where a node's code ends: its last token outside a comment, so not the blank lines and comments an indented block
 * runs on over. A string ends at its closing quote, past the last token inside it.
 */
export const codeEnd = (t: Flat, n: number, layout: Pick<TextLayout, "comments" | "strings">): number => {
    const between = (i: number) => takeWhile(ancestors(t, i), (p) => p !== n);
    const isCode = (i: number) => t.first[i] < 0 && t.end[i] > t.start[i] && !layout.comments.has(t.type[i]) && !between(i).some((p) => layout.comments.has(t.type[p]));
    const last = range(n + 1, afterSubtree(t, n)).findLast(isCode);
    if (last === undefined) return t.end[n];
    const str = between(last).findLast((p) => layout.strings.has(t.type[p]));
    return t.end[str ?? last];
};

/** Comments aside, and a string as one token. */
const codeTokens = (t: Flat, n: number, layout: TextLayout): number[] => {
    const out: number[] = [];
    // hot path: one pass over a subtree that jumps past each comment and string; as a filter climbing from every node to find one above it, a Kotlin corpus replay took about 6% longer (7 rounds, CPU time).
    for (let i = n, end = afterSubtree(t, n); i < end; i++) {
        const comment = layout.comments.has(t.type[i]);
        const str = layout.strings.has(t.type[i]);
        if (!comment && (str || t.first[i] < 0) && t.end[i] > t.start[i]) out.push(i);
        if (comment || str) i = afterSubtree(t, i) - 1;
    }
    return out;
};

const firstTokens = (layout: TextLayout) =>
    perTree((t: Flat) => {
        // Last first, so that of a line's tokens the Map keeps the first.
        const byLine = new Map(
            codeTokens(t, 0, layout)
                .map((n) => [lineOf(t, t.start[n]), n] as const)
                .reverse()
        );
        return Int32Array.from({ length: t.lineStarts.length + 1 }, (_, line) => byLine.get(line) ?? -1);
    });

/**
 * Whether the code's layout agrees with the parser's range for a unit ending at `end`, for a grammar whose tree can be
 * wrong with no error in it (Scala's reads `a |` at a line's end as a postfix operator, so a value ends a line early).
 * The unit's brackets balance; no line inside it after its name, as far left as its first, opens another declaration
 * (it swallowed the one after it); and the next line of code is no further right unless it opens a declaration after
 * a unit that is complete (else the unit ended early).
 */
export const laidOut = (layout: TextLayout) => {
    const firsts = firstTokens(layout);
    return (t: Flat, node: number, end: number, nameStart: number): boolean => {
        const first = firsts(t);
        const column = (n: number) => expandTabs(t.text.slice(t.lineStarts[lineOf(t, t.start[n]) - 1], t.start[n])).length;
        const declares = (n: number) => layout.declares.test(t.text.slice(t.start[n], t.start[n] + 40));
        const indent = column(first[lineOf(t, t.start[node])]);
        const last = lineOf(t, end - 1);
        if (range(lineOf(t, nameStart) + 1, last + 1).some((line) => first[line] >= 0 && column(first[line]) <= indent && declares(first[line]))) return false;
        // A unit that ends on `:`, `=`, an open bracket, a comma or an operator goes on below: what follows further right is its own.
        const open = /(?:[:=({[,]|\b(?:with|extends|match|then|else|do|yield)|[-+*/%<>&|^!~?])$/.test(t.text.slice(Math.max(t.start[node], end - 40), end));
        const next = first.findIndex((token, line) => line > last && token >= 0);
        if (next >= 0 && column(first[next]) > indent && (open || !declares(first[next]))) return false;
        return bracketsBalance(codeTokens(t, node, layout).filter((n) => t.start[n] < end).map((n) => t.type[n]));
    };
};
