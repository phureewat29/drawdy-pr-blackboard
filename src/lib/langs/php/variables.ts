/**
 * PHP's variables belong to their function. A variable a reference may change at any time (`&$x`, `global`, `static`,
 * a closure's `use (&$x)`), or any variable of a function that reaches its variables by name (`$$x`, `extract`,
 * `include`, `goto`), holds nothing known.
 */

import { groupToMap } from "../../core/maps.ts";
import { perKey } from "../../core/memo.ts";
import { afterSubtree, child, children, isComment, namedChildren, textOf, type Flat } from "../../engine/syntax.ts";
import { FUNCTIONS, nameText } from "./nodes.ts";

/** `values`: each plain `$x = …` write's value; `passed`: where it is passed whole to a call; `doc`: each value an inline `@var` above types, to its comment. */
type Var = { writes: number[]; values: Map<number, number>; param: number; use: "value" | "ref" | null; aliased: boolean; passed: number[]; doc: Map<number, number> };

/** An inline PHPDoc's `@var` tag: the variable it names before its type (`@var $x Foo`), the type, brackets and all, and the variable it names after it, if any. */
export const VAR_TAG = /@(?:phpstan-|psalm-)?var\s+(?:\$(\w+)\s+)?((?:[^\s{<(]|\{[^}]*\}|<[^>]*>|\([^)]*\))+)(?:\s+\$(\w+))?/g;

/** Parents that let a reference write the variable later. */
const ALIASING = new Set(["by_ref", "global_declaration", "static_variable_declaration", "reference_assignment_expression"]);

/** Writes but `$x = …`, by parent: the field the variable fills, or "" for any. */
const WRITES = new Map([["augmented_assignment_expression", "left"], ["update_expression", "argument"], ["unset_statement", ""], ["catch_clause", ""]]);

/** Where destructuring nests its targets: `[$a, $b] = …`, `foreach (… as $k => $v)`. */
const TARGETS = new Set(["list_literal", "array_creation_expression", "array_element_initializer", "pair"]);

const outermostTarget = (t: Flat, x: number): number => (TARGETS.has(t.type[t.parent[x]]) ? outermostTarget(t, t.parent[x]) : x);

/** How a variable node is written: null when read; the value of a plain `$x = …`; "write" for any other write; "alias" where a reference may write it later. */
const writeOf = (t: Flat, n: number): number | "write" | "alias" | null => {
    const p = t.parent[n];
    const pt = t.type[p];
    if (ALIASING.has(pt)) return "alias";
    if (pt === "assignment_expression" && t.field[n] === "left") return child(t, p, "right");
    const field = WRITES.get(pt);
    if (field === "" || field === t.field[n]) return "write";
    // A destructuring target is the variable itself, in a list or a pair, not an index or a value read.
    const x = outermostTarget(t, n);
    const top = t.type[t.parent[x]];
    const destructured = x !== n && top.includes("assignment") && t.field[x] === "left";
    const iterated = top === "foreach_statement" && namedChildren(t, t.parent[x])[0] !== x && t.field[x] !== "body";
    return destructured || iterated ? "write" : null;
};

const byName = (t: Flat, n: number, ty: string): boolean =>
    ty === "dynamic_variable_name" || ty === "goto_statement" || ty.startsWith("include") || ty.startsWith("require") || (ty === "function_call_expression" && /^\\?(extract|parse_str|eval)$/i.test(nameText(t, child(t, n, "function"))));

const usedVar = (t: Flat, u: number): number => (t.type[u] === "by_ref" ? namedChildren(t, u)[0] : u);

const usesOf = (t: Flat, fn: number): number[] => namedChildren(t, fn).flatMap((c) => (t.type[c] === "anonymous_function_use_clause" ? namedChildren(t, c) : []));

/** What a node of a function says of one of its variables; a variable's facts, in tree order, make its `Var`. */
type Fact = { name: string; write?: number; value?: [write: number, value: number]; aliased?: boolean; passed?: number; doc?: [value: number, comment: number]; param?: number; use?: "value" | "ref" };

const nameOf = (t: Flat, n: number): string => textOf(t, n).slice(1);

const ownsVariables = (ty: string): boolean => FUNCTIONS.has(ty) || ty.endsWith("class") || ty === "class_declaration";

/** A body's nodes in order, skipping the inside of nested functions and classes (an arrow function's body too) but keeping their own nodes. */
const ownNodes = (t: Flat, body: number): number[] => {
    const nodes: number[] = [];
    // hot path: a one-pass scanner over the body whose cursor jumps past each nested function's or class's subtree
    for (let n = body, end = body < 0 ? body : afterSubtree(t, body); n < end; n = ownsVariables(t.type[n]) ? afterSubtree(t, n) : n + 1) nodes.push(n);
    return nodes;
};

/** An inline `@var Foo $x` types $x from there on, as PHPStan reads it: above `$x = …;` that value, elsewhere a write of its own. */
const docFacts = (t: Flat, n: number): Fact[] => {
    const next = namedChildren(t, t.type[t.next[n]] === "expression_statement" ? t.next[n] : -1)[0];
    const left = t.type[next] === "assignment_expression" ? child(t, next, "left") : -1;
    return [...textOf(t, n).matchAll(VAR_TAG)].flatMap(([, before, , after]): Fact[] => {
        const name = before ?? after;
        if (t.type[left] === "variable_name" && (!name || textOf(t, left) === `$${name}`)) return [{ name: nameOf(t, left), doc: [child(t, next, "right"), n] }];
        return name ? [{ name, write: n }] : [];
    });
};

const variableFacts = (t: Flat, n: number): Fact[] => {
    const name = nameOf(t, n);
    const w = writeOf(t, n);
    const passed: Fact[] = t.type[t.parent[n]] === "argument" ? [{ name, passed: n }] : [];
    return w === null ? passed : [...passed, { name, write: n, aliased: w === "alias", value: typeof w === "number" ? [n, w] : undefined }];
};

/** A nested closure's `use (&$x)`, which may write the variable whenever the closure runs. */
const closureFacts = (t: Flat, n: number): Fact[] => usesOf(t, n).filter((u) => u !== usedVar(t, u)).map((u) => ({ name: nameOf(t, usedVar(t, u)), aliased: true }));

const factsAt = (t: Flat, n: number): Fact[] => {
    if (ownsVariables(t.type[n])) return closureFacts(t, n);
    if (isComment(t, n)) return docFacts(t, n);
    return t.type[n] === "variable_name" ? variableFacts(t, n) : [];
};

const headFacts = (t: Flat, fn: number): Fact[] => [
    ...namedChildren(t, child(t, fn, "parameters"))
        .filter((p) => t.type[child(t, p, "name")] === "variable_name")
        .map((p): Fact => ({ name: nameOf(t, child(t, p, "name")), param: p })),
    ...usesOf(t, fn).map((u): Fact => ({ name: nameOf(t, usedVar(t, u)), use: u === usedVar(t, u) ? "value" : "ref" })),
];

const varOf = (facts: readonly Fact[]): Var => ({
    writes: facts.flatMap((f) => (f.write === undefined ? [] : [f.write])),
    values: new Map(facts.flatMap((f) => (f.value ? [f.value] : []))),
    param: facts.findLast((f) => f.param !== undefined)?.param ?? -1,
    use: facts.findLast((f) => f.use !== undefined)?.use ?? null,
    aliased: facts.some((f) => f.aliased),
    passed: facts.flatMap((f) => (f.passed === undefined ? [] : [f.passed])),
    doc: new Map(facts.flatMap((f) => (f.doc ? [f.doc] : []))),
});

type Vars = { dynamic: boolean; vars: ReadonlyMap<string, Var> };

/** `dynamic` when the function reaches its variables by name. Memoized: it visits every node of the function. */
export const varsOf = perKey<Flat, number, Vars>({ dynamic: true, vars: new Map() }, (t, fn) => {
    const body = child(t, fn, "body");
    const own = ownNodes(t, body);
    const facts = [...headFacts(t, fn), ...own.flatMap((n) => factsAt(t, n))];
    return { dynamic: own.some((n) => byName(t, n, t.type[n])), vars: new Map([...groupToMap(facts, (f) => f.name)].map(([name, group]): [string, Var] => [name, varOf(group)])) };
});

/** Nodes whose statements run in order. */
const BLOCKS = new Set(["compound_statement", "colon_block", "case_statement", "default_statement"]);

const LOOPS = /^(while|do|for|foreach)_statement$/;

/** Whether a read comes after a variable's passing to a call, the call's own arguments aside: they run before it. */
export const after = (t: Flat, a: number, n: number): boolean => t.start[a] < t.start[n] && t.start[n] >= t.end[t.parent[t.parent[t.parent[a]]]];

/** Whether a loop in a function holds both nodes: one may run after the other there. */
export const inLoop = (t: Flat, fn: number, a: number, n: number): boolean => {
    const x = t.parent[a];
    if (x < 0 || x === fn) return false;
    return (LOOPS.test(t.type[x]) && t.start[x] <= t.start[n] && t.start[n] < t.end[x]) || inLoop(t, fn, x, n);
};

/**
 * The write a variable's read sees: the value of the nearest plain `$x = …;` statement before it in a block around
 * it; "start" when no write runs before it in its function; null when another kind of write may.
 */
export const reachOf = (t: Flat, fn: number, n: number, v: Var): number | "start" | null => {
    // An arrow function's body is one expression: any write in it may run before the read.
    if (t.type[fn] === "arrow_function") return v.writes.length > 0 ? null : "start";
    const inside = (w: number, node: number) => node >= 0 && t.start[node] <= t.start[w] && t.start[w] < t.end[node];
    const writesIn = (node: number, but = -1) => v.writes.filter((w) => inside(w, node) && !inside(w, but));
    /** The write the nearest statement before x makes: its value, or null for any other; undefined when none writes. */
    const lastBefore = (x: number): number | null | undefined => {
        const siblings = children(t, t.parent[x]);
        const s = siblings.slice(0, siblings.indexOf(x)).findLast((c) => writesIn(c).length > 0);
        if (s === undefined) return undefined;
        const ws = writesIn(s);
        const value = ws.length === 1 ? v.values.get(ws[0]) : undefined;
        return value !== undefined && t.type[s] === "expression_statement" && t.parent[ws[0]] === namedChildren(t, s)[0] ? value : null;
    };
    const writtenFirst = (p: number, x: number): boolean => {
        const pt = t.type[p];
        // A write anywhere in a loop may run before the read's next turn.
        if (LOOPS.test(pt)) return writesIn(p).length > 0;
        // One branch runs: only the conditions run before it, `if`'s and every `elseif`'s.
        if (pt === "if_statement" || pt === "conditional_expression") return [p, ...namedChildren(t, p).filter((c) => t.type[c] === "else_if_clause")].some((c) => child(t, c, "condition") !== x && writesIn(child(t, c, "condition")).length > 0);
        // `$x = $x->next()`: the right side runs before the write.
        if (pt === "assignment_expression" && t.field[x] === "right") return writesIn(p, x).some((w) => w !== child(t, p, "left"));
        return writesIn(p, x).length > 0;
    };
    const from = (x: number): number | "start" | null => {
        const p = t.parent[x];
        if (p < 0 || x === fn) return null;
        if (!BLOCKS.has(t.type[p])) return writtenFirst(p, x) ? null : from(p);
        const write = lastBefore(x);
        if (write !== undefined) return write;
        return p === child(t, fn, "body") ? "start" : from(p);
    };
    return from(n);
};
