/** Tree-sitter trees flattened into typed arrays, so the linkers read plain numbers instead of crossing into WebAssembly per node. */

import { Language, Parser, Query, type Tree } from "../../vendor/web-tree-sitter.ts";
import { invariant, range } from "../../vendor/es-toolkit.ts";
import { groupToMap } from "../core/maps.ts";
import { startOnce } from "../core/promises.ts";
import { lineAt, lineStartsOf } from "../core/text.ts";

// The vendored file is untyped JavaScript, so its classes' instance types are named here.
type Lang = InstanceType<typeof Language>;
type ParseTree = InstanceType<typeof Tree>;
type TagQuery = InstanceType<typeof Query>;

/** A syntax tree as arrays indexed by node id; node 0 is the root. */
export type Flat = {
    text: string;
    count: number;
    type: string[];
    /** "" for a node in no field. */
    field: string[];
    named: Uint8Array;
    start: Uint32Array;
    end: Uint32Array;
    parent: Int32Array;
    first: Int32Array;
    next: Int32Array;
    prev: Int32Array;
    lineStarts: number[];
    /** Characters inside ERROR nodes, plus one for each MISSING node. */
    errors: number;
    /** The `definition.*` captures of the grammar's `tags.scm`, on node ids, when it has one. */
    tags?: { capture: string; node: number }[];
};

/** `units`: the query whose definitions a tree carries as `tags`; `prepare`: the text parsed in place of a file's. */
type GrammarUse = { units?: string; prepare?: (grammar: string, text: string) => string };

/** `text` is read in place of the file's and has its length. */
export type ParseInput = { grammar: string; text: string };

export type Syntax = {
    /** A second load of a grammar is a no-op. */
    add: (grammar: string, bytes: Uint8Array, use?: GrammarUse) => Promise<void>;
    /** Null when the grammar isn't loaded or the tree can't be trusted. `as`: what to parse instead (a Vue file's script blocks). */
    parse: (path: string, text: string, as?: ParseInput) => Flat | null;
};

// Above this share of its text in ERROR and MISSING nodes, a file goes to the line patterns: the scored PRs peak at
// 0.6 %, React's Flow files, which broke the parser's links, measure 3.2 % and more.
const MAX_ERROR_SHARE = 0.02;

const LEADING_COMMENTS = /^(?:\s*(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/))*/;

const readable = (t: Flat): boolean => !/@flow\b/.test(LEADING_COMMENTS.exec(t.text)?.[0] ?? "") && t.errors <= t.text.length * MAX_ERROR_SHARE;

const defines = (capture: string) => capture.startsWith("definition.");

/** Only the patterns that define something stay on, with all their captures: a predicate may read one (`(#any-of? @ignore "def" …)` fails on a capture turned off). */
const definitions = (lang: Lang, source: string): TagQuery => {
    const query = new Query(lang, source);
    const names: string[] = query.captureNames;
    const quantifiers: readonly (readonly number[])[] = query.captureQuantifiers;
    quantifiers.forEach((used, pattern) => {
        if (!used.some((q, capture) => q !== 0 && defines(names[capture]))) query.disablePattern(pattern);
    });
    return query;
};

const startRuntime = startOnce((bytes: Uint8Array): Promise<void> => Parser.init({ wasmBinary: bytes, locateFile: (name: string) => name }));

/** `grammarOf`: the grammar a path is parsed with, where `parse` isn't told one. */
export const createSyntax = async (runtimeBytes: Uint8Array, grammarOf: (path: string) => string | null): Promise<Syntax> => {
    await startRuntime(runtimeBytes);
    const languages = new Map<string, Lang>();
    const queries = new Map<string, TagQuery>();
    const uses = new Map<string, GrammarUse>();
    const parser = new Parser();
    return {
        add: async (grammar, bytes, use = {}) => {
            if (languages.has(grammar)) return;
            const lang = await Language.load(bytes);
            languages.set(grammar, lang);
            uses.set(grammar, use);
            if (use.units) queries.set(grammar, definitions(lang, use.units));
        },
        parse: (path, text, as) => {
            const g = as?.grammar ?? grammarOf(path);
            const lang = g ? languages.get(g) : undefined;
            if (!g || !lang) return null;
            parser.setLanguage(lang);
            const prepare = uses.get(g)?.prepare;
            const source = as?.text ?? text;
            const tree = parser.parse(prepare ? prepare(g, source) : source, null, undefined);
            if (!tree) return null;
            try {
                const query = queries.get(g);
                const flat = flatten(tree, text, lang, query ? query.captures(tree.rootNode).filter((c: { name: string }) => defines(c.name)) : null);
                return readable(flat) ? flat : null;
            } finally {
                tree.delete();
            }
        },
    };
};

// One pre-order cursor walk over every node, captures moved onto the flat ids.
const flatten = (tree: ParseTree, text: string, lang: Lang, captures: { name: string; node: { id: number; startIndex: number } }[] | null): Flat => {
    // The captured nodes by where they start, so only a node starting there is asked for its id.
    const wanted = groupToMap(captures ?? [], (c) => c.node.startIndex);
    const tags: { capture: string; node: number }[] = [];
    const fieldNames = lang.fields;
    const types = lang.types;
    // Whether a node is named depends on its type alone: asked once per type rather than once per node.
    const namedType: (boolean | undefined)[] = [];
    // Every node the walk visits, ERROR and MISSING ones too: the arrays are sized once.
    const size: number = tree.rootNode.descendantCount;
    const type: string[] = [];
    const field: string[] = [];
    const named = new Uint8Array(size);
    const start = new Uint32Array(size);
    const end = new Uint32Array(size);
    const parent = new Int32Array(size);
    const first = new Int32Array(size);
    const next = new Int32Array(size);
    const prev = new Int32Array(size);
    // Whether a node is an ERROR or sits inside one, so nested errors count once.
    const withinError = new Uint8Array(size);
    let errors = 0;
    const c = tree.walk();
    let count = 0;
    const stack: number[] = [];
    const lastChild: number[] = [];
    const add = (): number => {
        const id = count++;
        const typeId = c.nodeTypeId;
        type[id] = types[typeId] ?? c.nodeType;
        const f = c.currentFieldId;
        field[id] = f ? (fieldNames[f] ?? "") : "";
        named[id] = (namedType[typeId] ??= lang.nodeTypeIsNamed(typeId)) ? 1 : 0;
        const s = c.startIndex;
        const e = c.endIndex;
        start[id] = s;
        end[id] = e;
        first[id] = -1;
        next[id] = -1;
        prev[id] = -1;
        const p = stack.length > 0 ? stack[stack.length - 1] : -1;
        parent[id] = p;
        const outer = p >= 0 && withinError[p] === 1;
        withinError[id] = outer || type[id] === "ERROR" ? 1 : 0;
        if (!outer && type[id] === "ERROR") errors += e - s;
        // A MISSING node takes no room.
        if (s === e && c.nodeIsMissing) errors++;
        const here = wanted.size > 0 ? wanted.get(s) : undefined;
        if (here) tags.push(...capturedAt(here, c.nodeId, id));
        if (p < 0) return id;
        const last = lastChild[lastChild.length - 1];
        if (last < 0) first[p] = id;
        else next[last] = id;
        prev[id] = last;
        lastChild[lastChild.length - 1] = id;
        return id;
    };
    add();
    let current = 0;
    // hot path: one tree-sitter cursor walk over every node; the cursor's place and the stack of open parents are its state.
    for (;;) {
        if (c.gotoFirstChild()) {
            stack.push(current);
            lastChild.push(-1);
            current = add();
            continue;
        }
        // hot path: the climb back up from a node with no child, to the next sibling of it or of a node above.
        for (;;) {
            if (c.gotoNextSibling()) {
                current = add();
                break;
            }
            if (!c.gotoParent()) {
                current = -1;
                break;
            }
            // Back at a parent, whose id is never read again.
            stack.pop();
            lastChild.pop();
        }
        if (current < 0) break;
    }
    c.delete();
    // A typed array drops a write past its end: a walk longer than the count would lose nodes unseen.
    invariant(count === size, `the walk met ${count} nodes, the tree counts ${size}`);
    return { text, count, type, field, named, start, end, parent, first, next, prev, lineStarts: lineStartsOf(text), errors, ...(captures ? { tags } : {}) };
};

/** `node` is tree-sitter's id; `id`, the flat one. */
const capturedAt = (here: readonly { name: string; node: { id: number } }[], node: number, id: number) => here.filter((w) => w.node.id === node).map((w) => ({ capture: w.name, node: id }));

// Every pass over a tree's nodes, and every walk over a node's children or up its parents, goes through these.
export const eachNode = (t: Flat, visit: (n: number) => void): void => {
    // hot path: every pass over a tree's nodes; with these loops, bindNames' cursor and sitesOf's loop, Python, Go and Rust went from 3.1% slower to under 1% (8 rounds, CPU time).
    for (let n = 0; n < t.count; n++) visit(n);
};

export const nodesWhere = (t: Flat, keep: (n: number) => boolean): number[] => {
    const out: number[] = [];
    // hot path: as range(count).filter, an array of every node id on each call, C's units pass took 15.2% longer (median of 21 pairs, CPU time).
    for (let n = 0; n < t.count; n++) if (keep(n)) out.push(n);
    return out;
};

/** The first node in pre-order, so the first to start, that `test` takes; -1 for none. */
export const findNode = (t: Flat, test: (n: number) => boolean): number => {
    // hot path: a first match over a tree's nodes, as eachNode's pass and measured with it.
    for (let n = 0; n < t.count; n++) if (test(n)) return n;
    return -1;
};

export const children = (t: Flat, n: number): number[] => {
    const out: number[] = [];
    // hot path: one pass along a sibling chain, a linked list in typed arrays (`first`, `next`) that no array method can follow.
    for (let c = t.first[n]; c >= 0; c = t.next[c]) out.push(c);
    return out;
};

/**
 * Java, Kotlin, Rust and Scala add `line_comment` and `block_comment`, JavaScript and TypeScript `html_comment` (a
 * `<!--` or `-->` line). Haskell's `haddock` isn't here: no reader counted it, and its pack lists it where it matters.
 */
const COMMENTS: ReadonlySet<string> = new Set(["comment", "line_comment", "block_comment", "html_comment"]);

export const isComment = (t: Flat, n: number): boolean => COMMENTS.has(t.type[n]);

/** A node's named children but comments: tree-sitter puts a comment wherever it's written, so `f(a, // why\n b)` has two arguments. */
export const namedChildren = (t: Flat, n: number): number[] => children(t, n).filter((c) => t.named[c] && !isComment(t, c));

/** The first child in a field, or -1. */
export const child = (t: Flat, n: number, field: string): number => {
    // hot path: a first match along the sibling chain; with child, childOfType, tokenOf and nextSibling as one shared closure scan, C's units pass took 2.0% longer (median of 21 pairs, CPU time).
    for (let c = t.first[n]; c >= 0; c = t.next[c]) if (t.field[c] === field) return c;
    return -1;
};
/** The first child of a type, or -1. */
export const childOfType = (t: Flat, n: number, type: string): number => {
    // hot path: a first match along the sibling chain, as child's: one shared closure scan cost C's units 2.0%.
    for (let c = t.first[n]; c >= 0; c = t.next[c]) if (t.type[c] === type) return c;
    return -1;
};
/** A node's keyword or punctuation child of that type, or -1. */
export const tokenOf = (t: Flat, n: number, token: string): number => {
    // hot path: a first match along the sibling chain, as child's: one shared closure scan cost C's units 2.0%.
    for (let c = t.first[n]; c >= 0; c = t.next[c]) if (!t.named[c] && t.type[c] === token) return c;
    return -1;
};
export const hasToken = (t: Flat, n: number, token: string): boolean => tokenOf(t, n, token) >= 0;
export const tokensOf = (t: Flat, n: number): string[] => children(t, n)
        .filter((c) => !t.named[c])
        .map((c) => t.type[c]);
export const textOf = (t: Flat, n: number): string => t.text.slice(t.start[n], t.end[n]);
/** 1-based line of an offset. */
export const lineOf = (t: Flat, offset: number): number => lineAt(t.lineStarts, offset);
export const prevSibling = (t: Flat, n: number): number => (n >= 0 ? t.prev[n] : -1);
/** The first sibling after `n` that `skipped` doesn't take, or -1. */
export const nextSibling = (t: Flat, n: number, skipped: (x: number) => boolean): number => {
    // hot path: a first match along the sibling chain, as child's: one shared closure scan cost C's units 2.0%.
    for (let x = t.next[n]; x >= 0; x = t.next[x]) if (!skipped(x)) return x;
    return -1;
};

/** The nodes above `n`, nearest first. */
export const ancestors = (t: Flat, n: number): number[] => {
    const out: number[] = [];
    // hot path: one pass up the parent chain, a linked list in a typed array (`parent`) that no array method can follow.
    for (let x = t.parent[n]; x >= 0; x = t.parent[x]) out.push(x);
    return out;
};

/** The nearest node at or above `n`, of the `depth` nodes from it up, that `test` takes; -1 for none. */
export const closest = (t: Flat, n: number, test: (x: number) => boolean, depth = Infinity): number => {
    // hot path: a first match up the parent chain, a linked list no array method can follow; it stops at the first node `test` takes.
    for (let x = n, k = 0; x >= 0 && k < depth; x = t.parent[x], k++) if (test(x)) return x;
    return -1;
};

/** The nearest node above `n` whose type is one of `types`, or -1. */
export const ancestorOfType = (t: Flat, n: number, types: ReadonlySet<string>): number => closest(t, t.parent[n], (x) => types.has(t.type[x]));

const ERROR: ReadonlySet<string> = new Set(["ERROR"]);

export const inError = (t: Flat, n: number): boolean => ancestorOfType(t, n, ERROR) >= 0;

/** The first id after a node's subtree, or the count: ids run in pre-order, so the subtree is the ids from the node up to this one. */
export const afterSubtree = (t: Flat, n: number): number => {
    let x = n;
    // hot path: the climb to the nearest node at or above with a next sibling; as closest with a test, C's decls pass took 10.9% longer (median of 21 pairs, CPU time).
    while (x >= 0 && t.next[x] < 0) x = t.parent[x];
    return x >= 0 ? t.next[x] : t.count;
};

/** A node and every node under it, in pre-order. */
export const subtree = (t: Flat, n: number): number[] => range(n, afterSubtree(t, n));
