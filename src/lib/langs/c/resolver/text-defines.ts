/**
 * What a file read as text alone may define: each name written at brace depth 0 before a parenthesized list that no
 * `;`, `,` or `=` follows (`int f(void) BEGIN`, K&R's `int f(a) int a; {`), and what the macros used there may write.
 * Every branch of every conditional is read from the depth its conditional starts at. Where the branches of one end at
 * different depths, the file is read once per branch number instead, each conditional taking that branch or, past its
 * last, its `#else`. Where those readings' braces don't balance either, depth is no guide: every name shaped as a
 * definition, and what every macro used may write, counts.
 */

import { argumentsAt, emptyWrites, IDENT, KEYWORDS, shapesIn, tokens, useWrites, type Reacher, type Writes } from "../expand.ts";
import { NEXT_BRANCH, OPENS_CONDITIONAL, type Preproc } from "../preproc.ts";

type Role = "if" | "elif" | "else" | "endif";
/** `at`: the branch each conditional open around the tokens is in. */
type Span = { kind: "text"; toks: string[]; at: [number, number][] } | { kind: Role };
/** `final`: its last branch is an `#else`. */
type Cond = { branches: number; final: boolean };
/** `ok`: its braces still balance. */
type Reading = { depth: number; ok: boolean; found: Set<string>; writes: Writes };

const emptyReading = (): Reading => ({ depth: 0, ok: true, found: new Set(), writes: emptyWrites() });

/** A branch or an end with no conditional open plays no part. */
const roleOf = (name: string, open: boolean): Role | null => {
    if (OPENS_CONDITIONAL.test(name)) return "if";
    if (!open) return null;
    if (NEXT_BRANCH.test(name)) return name === "else" ? "else" : "elif";
    return name === "endif" ? "endif" : null;
};

const spansOf = (body: string, directives: Preproc["directives"]): { spans: Span[]; conds: Cond[] } => {
    const conds: Cond[] = [];
    const spans: Span[] = [];
    const stack: number[] = [];
    const text = (from: number, to: number) => spans.push({ kind: "text", toks: tokens(body, from, to), at: stack.map((c) => [c, conds[c].branches - 1]) });
    // hot path: a one-pass state machine over the directives, the conditionals open around each text its state.
    for (const [k, d] of directives.entries()) {
        text(directives[k - 1]?.end ?? 0, d.start);
        const role = roleOf(d.name, stack.length > 0);
        if (!role) continue;
        spans.push({ kind: role });
        if (role === "if") {
            stack.push(conds.length);
            conds.push({ branches: 1, final: false });
            continue;
        }
        if (role === "endif") {
            stack.pop();
            continue;
        }
        const c = conds[stack[stack.length - 1]];
        c.branches++;
        c.final ||= role === "else";
    }
    text(directives.at(-1)?.end ?? 0, body.length);
    return { spans, conds };
};

/** Where the parenthesized list after a name starts: `f(…)`, or `(f)(…)`, which names f alike; -1 for neither. */
const listAfter = (toks: readonly string[], i: number): number => {
    if (toks[i + 1] === "(") return i + 1;
    return toks[i - 1] === "(" && toks[i + 1] === ")" && toks[i + 2] === "(" ? i + 2 : -1;
};

/** Goes on from where `state` stands. */
const scan = (toks: readonly string[], reach: Reacher, state: Reading) => {
    // hot path: a one-pass scanner over a file's tokens, the brace depth its state.
    for (const [i, tok] of toks.entries()) {
        if (!state.ok) return;
        if (tok === "{") state.depth++;
        if (tok === "}" && --state.depth < 0) state.ok = false;
        if (state.depth !== 0 || !IDENT.test(tok) || KEYWORDS.has(tok)) continue;
        useWrites(toks, i, reach, state.writes);
        const at = listAfter(toks, i);
        if (at < 0) continue;
        const call = argumentsAt(toks, at);
        if (!call) {
            state.ok = false;
            continue;
        }
        // A list that ends where a directive starts may be a definition's: what follows is the branches'.
        const next = toks[call.end];
        if (next !== undefined && /^[;,=]$/.test(next)) continue;
        state.found.add(tok);
        // A macro's use read as a declarator, `FN(helper)(void)`, may define any name of its arguments.
        if (next === "(")
            toks
                .slice(at, call.end)
                .filter((t) => IDENT.test(t))
                .forEach((t) => state.found.add(t));
    }
};

const readAllBranches = (spans: readonly Span[], reach: Reacher): Reading => {
    const all = emptyReading();
    const open: { start: number; ends: number[]; final: boolean }[] = [];
    const step = (sp: Span) => {
        if (sp.kind === "text") return scan(sp.toks, reach, all);
        if (sp.kind === "if") return void open.push({ start: all.depth, ends: [], final: false });
        const top = sp.kind === "endif" ? open.pop() : open.at(-1);
        if (!top) return;
        top.ends.push(all.depth);
        if (sp.kind !== "endif") {
            all.depth = top.start;
            top.final ||= sp.kind === "else";
            return;
        }
        // No `#else`: a build may take no branch, and stay at the depth it started at.
        if (!top.final) top.ends.push(top.start);
        all.depth = top.ends[0];
        if (top.ends.some((e) => e !== top.ends[0])) all.ok = false;
    };
    spans.forEach(step);
    return all;
};

const takenIn = (c: Cond, k: number): number => {
    if (k < c.branches) return k;
    return c.final ? c.branches - 1 : -1;
};

const readByBranchNumber = (spans: readonly Span[], conds: readonly Cond[], reach: Reacher): Reading[] => {
    const most = Math.max(1, ...conds.map((c) => c.branches + (c.final ? 0 : 1)));
    return Array.from({ length: most }, (_, k) => {
        const r = emptyReading();
        scan(spans.flatMap((sp) => (sp.kind === "text" && sp.at.every(([c, b]) => takenIn(conds[c], k) === b) ? sp.toks : [])), reach, r);
        return r;
    });
};

export const textDefines = (body: string, directives: Preproc["directives"], reach: Reacher): { names: Set<string>; writes: Writes } => {
    const { spans, conds } = spansOf(body, directives);
    const all = readAllBranches(spans, reach);
    const readings = all.ok && all.depth === 0 ? [all] : readByBranchNumber(spans, conds, reach);
    if (readings.every((r) => r.ok && r.depth === 0)) {
        const writes = readings.map((r) => r.writes);
        return {
            names: new Set(readings.flatMap((r) => [...r.found])),
            writes: { names: new Set(writes.flatMap((w) => [...w.names])), reaches: new Set(writes.flatMap((w) => [...w.reaches])), tokens: new Set(writes.flatMap((w) => [...w.tokens])) },
        };
    }
    const toks = spans.flatMap((sp) => (sp.kind === "text" ? sp.toks : []));
    const writes = emptyWrites();
    toks.forEach((tok, i) => {
        if (IDENT.test(tok)) useWrites(toks, i, reach, writes);
    });
    return { names: new Set(shapesIn(toks)), writes };
};
