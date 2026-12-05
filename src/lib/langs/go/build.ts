/** Go's build constraints, as go/build reads them: a declaration links only from code whose build always holds its file. */

import { memoize, range, uniq } from "../../../vendor/es-toolkit.ts";
import { getOrMake } from "../../core/maps.ts";
import { fileName } from "../../core/paths.ts";
import { type Flat } from "../../engine/syntax.ts";
import { perTree } from "../../core/memo.ts";
import { wordSet } from "../../core/text.ts";

const GOOS = wordSet("aix android darwin dragonfly freebsd hurd illumos ios js linux nacl netbsd openbsd plan9 solaris wasip1 windows zos");
const GOARCH = wordSet("386 amd64 amd64p32 arm armbe arm64 arm64be loong64 mips mipsle mips64 mips64le mips64p32 mips64p32le ppc ppc64 ppc64le riscv riscv64 s390 s390x sparc sparc64 wasm");
const UNIX = wordSet("aix android darwin dragonfly freebsd hurd illumos ios linux netbsd openbsd solaris");
/** A build for the key GOOS also satisfies the value's tag. */
const ALSO = new Map([
    ["android", "linux"],
    ["illumos", "solaris"],
    ["ios", "darwin"],
]);

type Expr = { op: "tag"; tag: string } | { op: "not"; x: Expr } | { op: "and"; a: Expr; b: Expr } | { op: "or"; a: Expr; b: Expr };

/** `at` is the token after the expression; null when it doesn't parse. */
type Parsed = { e: Expr; at: number } | null;

const parseExpr = (src: string): Expr | null => {
    const tokens = src.match(/!|&&|\|\||\(|\)|[\w.]+/g) ?? [];
    const chain = (left: Parsed, op: "&&" | "||", next: (at: number) => Parsed): Parsed => {
        if (!left || tokens[left.at] !== op) return left;
        const right = next(left.at + 1);
        return right ? chain({ e: { op: op === "&&" ? "and" : "or", a: left.e, b: right.e }, at: right.at }, op, next) : null;
    };
    const or = (at: number): Parsed => chain(and(at), "||", and);
    const and = (at: number): Parsed => chain(not(at), "&&", not);
    const not = (at: number): Parsed => {
        if (tokens[at] === "!") {
            const x = not(at + 1);
            return x && { e: { op: "not", x: x.e }, at: x.at };
        }
        if (tokens[at] === "(") {
            const x = or(at + 1);
            return x && tokens[x.at] === ")" ? { e: x.e, at: x.at + 1 } : null;
        }
        const tag = tokens[at];
        return tag && /^[\w.]+$/.test(tag) ? { e: { op: "tag", tag }, at: at + 1 } : null;
    };
    const parsed = or(0);
    return parsed && parsed.at === tokens.length ? parsed.e : null;
};

const all = (xs: Expr[]): Expr | null => xs.reduce<Expr | null>((a, b) => (a ? { op: "and", a, b } : b), null);

/** `// +build` lines, each `a,b c` read as (a && b) || c. */
const plusBuild = (header: string): Expr[] =>
    [...header.matchAll(/^\/\/\s*\+build\s+(.+)$/gm)].flatMap((m) => {
        const options = m[1].trim().split(/\s+/).map((o) => all(o.split(",").map((term): Expr => (term.startsWith("!") ? { op: "not", x: { op: "tag", tag: term.slice(1) } } : { op: "tag", tag: term }))));
        const line = options.reduce<Expr | null>((a, b) => (a && b ? { op: "or", a, b } : (a ?? b)), null);
        return line ? [line] : [];
    });

const nameTags = (name: string): string[] => {
    const under = name.indexOf("_");
    if (under < 0) return [];
    const parts = name.slice(under).split("_");
    const l = parts.at(-1) === "test" ? parts.slice(0, -1) : parts;
    const n = l.length;
    if (n >= 2 && GOOS.has(l[n - 2]) && GOARCH.has(l[n - 1])) return [l[n - 2], l[n - 1]];
    return n >= 1 && (GOOS.has(l[n - 1]) || GOARCH.has(l[n - 1])) ? [l[n - 1]] : [];
};

/**
 * Null when the file has none; "unknown" when its `//go:build` line doesn't parse. The name's tags end at its first
 * dot, so `types_linux.pb.go` is linux's.
 */
const constraintOf = (path: string, text: string): Expr | null | "unknown" => {
    const base = fileName(path);
    const terms = nameTags(base.includes(".") ? base.slice(0, base.indexOf(".")) : base).map((tag): Expr => ({ op: "tag", tag }));
    const header = text.slice(0, Math.max(0, text.search(/^\s*package\s/m)));
    const goBuild = /^\/\/go:build\s+(.+)$/m.exec(header);
    if (!goBuild) return all([...terms, ...plusBuild(header)]);
    const e = parseExpr(goBuild[1].trim());
    return e ? all([...terms, e]) : "unknown";
};

/** Per tree: a cache keyed by path would outlive the review that read it. */
const constraintsOf = perTree((t: Flat) => memoize((path: string) => constraintOf(path, t.text)));
const constraintOfFile = (f: { path: string; flat: Flat }): Expr | null | "unknown" => constraintsOf(f.flat)(f.path);

const tagsOf = (e: Expr): string[] => {
    switch (e.op) {
        case "tag":
            return [e.tag];
        case "not":
            return tagsOf(e.x);
        case "and":
        case "or":
            return [...tagsOf(e.a), ...tagsOf(e.b)];
    }
};

type Env = { goos: string; goarch: string; on: ReadonlySet<string> };
const holds = (e: Expr, env: Env): boolean => {
    switch (e.op) {
        case "not":
            return !holds(e.x, env);
        case "and":
            return holds(e.a, env) && holds(e.b, env);
        case "or":
            return holds(e.a, env) || holds(e.b, env);
        case "tag":
            return tagHolds(e.tag, env);
    }
};
const tagHolds = (tag: string, env: Env): boolean => {
    if (GOOS.has(tag)) return tag === env.goos || ALSO.get(env.goos) === tag;
    if (GOARCH.has(tag)) return tag === env.goarch;
    if (tag === "unix") return UNIX.has(env.goos);
    if (/^go1\.\d+$/.test(tag)) return true;
    return env.on.has(tag);
};

const builds = (exprs: Expr[]): Env[] | null => {
    const free = uniq(exprs.flatMap(tagsOf)).filter((t) => !GOOS.has(t) && !GOARCH.has(t) && t !== "unix" && !/^go1\.\d+$/.test(t));
    if (free.length > 6) return null;
    const choices = range(1 << free.length).map((mask) => free.filter((_, i) => mask & (1 << i)));
    return [...GOOS].flatMap((goos) => [...GOARCH].flatMap((goarch) => choices.map((on) => ({ goos, goarch, on: new Set(on) }))));
};

const reachedFrom = perTree((): WeakMap<Flat, boolean> => new WeakMap());

/** Whether every build that holds `from` holds `to` too, so a declaration in `to` is the one `from`'s code sees. */
export const reaches = (from: { path: string; flat: Flat }, to: { path: string; flat: Flat }): boolean => {
    if (from.path === to.path) return true;
    const target = constraintOfFile(to);
    if (target === null) return true;
    const source = constraintOfFile(from);
    if (target === "unknown" || source === "unknown") return false;
    return getOrMake(reachedFrom(from.flat), to.flat, () => {
        const envs = builds(source ? [source, target] : [target]);
        return envs !== null && envs.every((env) => (source !== null && !holds(source, env)) || holds(target, env));
    });
};

/** Whether no build holds a file: `//go:build ignore` and the like. */
export const ignored = (path: string, text: string): boolean => {
    const c = constraintOf(path, text);
    if (c === null) return false;
    if (c === "unknown") return true;
    const envs = builds([c]);
    return envs === null ? false : envs.every((env) => env.on.has("ignore") || !holds(c, env));
};
