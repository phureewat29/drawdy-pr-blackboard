import type { ModuleContext } from "../../engine/pack.ts";
import { memoize, uniqBy } from "../../../vendor/es-toolkit.ts";
import { getOrMake } from "../../core/maps.ts";
import { dirOf, foldersUp, inDir } from "../../core/paths.ts";
import { child, namedChildren, textOf, type Flat } from "../../engine/syntax.ts";
import { argsOf, keyword, nameOf, opOf, statementsOf } from "./nodes.ts";
import { defsNamed, type Mod, type Outline } from "./outline.ts";

type MixFile = { path: string; t: Flat; o: Outline };

/** In elixir-lang/elixir every project has all of these. */
const STDLIB_APPS = ["elixir", "eex", "ex_unit", "iex", "logger", "mix"].map((app) => `lib/${app}`);

export const mixOf = (dir: string): string => inDir(dir, "mix.exs");

/**
 * The folder holding a file's deepest `lib/` or `test/`, after the folders inside that `test/` (a fixture may be a
 * project of its own); where none of those has a `mix.exs`, each folder up. `first` of them are asked at once, the
 * rest only after.
 */
export const mixFolders = (path: string): { order: string[]; first: number } => {
    const parts = path.split("/").slice(0, -1);
    const at = (k: number) => parts.slice(0, k).join("/");
    const walk = foldersUp(dirOf(path));
    const deepest = parts.findLastIndex((p) => p === "lib" || p === "test");
    if (deepest < 0) return { order: walk, first: walk.length };
    const first = [...(parts[deepest] === "test" ? walk.slice(0, parts.length - deepest - 1) : []), at(deepest)];
    return { order: [...first, ...walk.filter((d) => !first.includes(d))], first: first.length };
};

/** Any (`""`) for a variable. */
const envOf = (t: Flat, param: number): string | null => {
    if (t.type[param] === "atom") return textOf(t, param).slice(1);
    return t.type[param] === "identifier" ? "" : null;
};

/** Each environment's first clause and the one expression its body gives, none after `_`; null where a clause names none. */
const clausesOf = (t: Flat, o: Outline, mod: Mod, fn: string): Map<string, number> | null => {
    const defs = defsNamed(o, mod, fn, 1).map((d) => {
        const env = envOf(t, argsOf(t, argsOf(t, d.node)[0])[0] ?? -1);
        return env === null ? null : { env, node: d.node };
    });
    const clauses = defs.filter((d) => d !== null);
    if (clauses.length < defs.length) return null;
    const wild = clauses.findIndex((c) => c.env === "");
    return new Map(
        uniqBy(wild < 0 ? clauses : clauses.slice(0, wild + 1), (c) => c.env).map((c) => {
            const body = statementsOf(t, c.node);
            return [c.env, body.length === 1 ? body[0] : -1];
        })
    );
};

const ofMixEnv = (t: Flat, value: number): boolean => argsOf(t, value).length === 1 && /^Mix\.env(\(\))?$/.test(textOf(t, argsOf(t, value)[0]));

/**
 * `elixirc_paths` by environment: a list of strings, or a function of `Mix.env()` whose clauses each name an
 * environment (`""`: any other) and give a list, lists joined by `++` or another environment's (Livebook's); Mix's
 * `lib` where it isn't set. Null where the file says it otherwise.
 */
const elixircPaths = ({ t, o }: MixFile): Map<string, string[]> | null => {
    const mod = o.mods.find((m) => defsNamed(o, m, "project", 0).length === 1);
    const list = mod ? (statementsOf(t, defsNamed(o, mod, "project", 0)[0].node).pop() ?? -1) : -1;
    if (!mod || t.type[list] !== "list") return null;
    const value = keyword(t, namedChildren(t, list), "elixirc_paths");
    const standard = new Map<string, string[]>([["", ["lib"]]]);
    if (value === -1) return standard;
    const fn = nameOf(t, value);
    const clauses = fn && ofMixEnv(t, value) ? clausesOf(t, o, mod, fn) : new Map([["", value]]);
    if (!clauses || clauses.size === 0) return null;
    const paths = (n: number, depth: number): string[] | null => {
        if (t.type[n] === "list") {
            const items = namedChildren(t, n);
            return items.every((s) => t.type[s] === "string" && namedChildren(t, s).every((c) => t.type[c] === "quoted_content")) ? items.map((s) => textOf(t, s).slice(1, -1).replace(/\/$/, "")) : null;
        }
        if (opOf(t, n) === "++") {
            const left = paths(child(t, n, "left"), depth);
            const right = paths(child(t, n, "right"), depth);
            return left && right && [...left, ...right];
        }
        const arg = fn && nameOf(t, n) === fn && depth < 4 ? (argsOf(t, n)[0] ?? -1) : -1;
        const body = t.type[arg] === "atom" ? (clauses.get(textOf(t, arg).slice(1)) ?? clauses.get("")) : undefined;
        return body === undefined ? null : paths(body, depth + 1);
    };
    const read = [...clauses].flatMap(([env, body]) => {
        const p = paths(body, 0);
        return p ? [[env, p] as const] : [];
    });
    if (read.length < clauses.size) return null;
    const envs = new Map([...standard, ...read]);
    if (!clauses.has("")) envs.delete("");
    return envs;
};

export const foldersOf = (p: string | null): string[] => {
    if (p === null) return [];
    return STDLIB_APPS.includes(p) ? STDLIB_APPS : [p];
};

export const createMix = (files: readonly MixFile[], ctx: ModuleContext) => {
    const known = new Set(ctx.known);
    const exists = (path: string): boolean | undefined => (known.has(path) ? true : ctx.exists(path));
    const nearest = new Map<string, string | null>();
    /** The folder of its `mix.exs`; null where it isn't known or none is there. */
    const projectOf = (path: string): string | null =>
        getOrMake(nearest, dirOf(path), () => {
            const d = mixFolders(path).order.find((x) => exists(mixOf(x)) !== false);
            return d !== undefined && exists(mixOf(d)) ? d : null;
        });

    const byPath = new Map(files.map((f) => [f.path, f]));
    /** Mix's default where its `mix.exs` isn't there, null where it's there but not read. */
    const envsOf = memoize((dir: string): Map<string, string[]> | null => {
        const file = byPath.get(mixOf(dir));
        if (file) return elixircPaths(file);
        return ctx.text(mixOf(dir)) === undefined ? new Map([["", ["lib"]]]) : null;
    });

    const compiledIn = (dir: string, path: string): string[] =>
        [...(envsOf(dir) ?? [])].filter(([, paths]) => path.endsWith(".ex") && paths.some((c) => path.startsWith(`${inDir(dir, c)}/`))).map(([env]) => env);

    /** A project's own namespaces, which no alias a `use` injects plausibly shadows: its `MixProject` module's first part, its app camelized, and that with `Web`. */
    const rootsOf = (dir: string): Set<string> => {
        const text = ctx.text(mixOf(dir)) ?? "";
        const app = /\bapp:\s*:(\w+)/.exec(text)?.[1].replace(/(^|_)(\w)/g, (_, _u, c: string) => c.toUpperCase());
        return new Set([/defmodule\s+([A-Z]\w*)/.exec(text)?.[1], app, app && `${app}Web`].filter((x): x is string => !!x));
    };

    const runsIn = (p: string, path: string, envs: ReadonlyMap<string, string[]>): string[] => {
        const own = compiledIn(p, path);
        if (own.length > 0) return own;
        return path.startsWith(inDir(p, "test/")) ? ["test"] : [...envs.keys()];
    };

    /** Some environment compiles both a caller and an `.ex` file of its Mix project (in elixir-lang/elixir, of any app of the standard library). */
    const reaches = (from: string, to: string): boolean => {
        const p = projectOf(from);
        const envs = p === null ? null : envsOf(p);
        if (p === null || !envs) return false;
        const runs = runsIn(p, from, envs);
        return foldersOf(p).some((d) => {
            const at = compiledIn(d, to);
            return runs.some((e) => at.includes(e) || (!envsOf(d)?.has(e) && at.includes("")));
        });
    };

    return { projectOf, envsOf, compiledIn, rootsOf, reaches };
};

export type Mix = ReturnType<typeof createMix>;
