/** tree-sitter-elixir 0.3.5's node shapes. */

import { range } from "../../../vendor/es-toolkit.ts";
import { child, childOfType, namedChildren, textOf, type Flat } from "../../engine/syntax.ts";

/** As `tags.scm` lists them. */
export const DEFS: ReadonlySet<string> = new Set(["def", "defp", "defmacro", "defmacrop", "defguard", "defguardp", "defdelegate", "defn", "defnp"]);

/** Of those, the ones whose body runs as the module's code when called: `defn` is Nx's, compiled by its own rules. */
export const BODIES: ReadonlySet<string> = new Set(["def", "defp", "defmacro", "defmacrop"]);

export const MODULES: ReadonlySet<string> = new Set(["defmodule", "defprotocol", "defimpl"]);

/** Nodes whose statements a directive (`alias`, `import`, `use`) reaches, from where it stands to the node's end. */
export const SCOPES: ReadonlySet<string> = new Set(["source", "do_block", "else_block", "rescue_block", "catch_block", "after_block", "body", "block"]);

/** The parts of a do-block after its `do` part: what the `do` part sets up doesn't reach them. */
export const SUB_BLOCKS: ReadonlySet<string> = new Set(["else_block", "rescue_block", "catch_block", "after_block"]);

export const opOf = (t: Flat, n: number): string => {
    const op = child(t, n, "operator");
    return op >= 0 ? textOf(t, op) : "";
};

export const nameOf = (t: Flat, call: number): string | null => {
    const target = child(t, call, "target");
    return target >= 0 && t.type[target] === "identifier" ? textOf(t, target) : null;
};

export const argsOf = (t: Flat, call: number): number[] => {
    const args = childOfType(t, call, "arguments");
    return args >= 0 ? namedChildren(t, args) : [];
};

export const doBlockOf = (t: Flat, call: number): number => childOfType(t, call, "do_block");

export const bodyOf = (t: Flat, call: number): number => (doBlockOf(t, call) >= 0 ? doBlockOf(t, call) : option(t, call, "do"));

export const statementsOf = (t: Flat, call: number): number[] => {
    const b = bodyOf(t, call);
    if (b < 0) return [];
    return t.type[b] === "do_block" ? namedChildren(t, b) : [b];
};

/** `unquote_splicing` spreads arguments no one can count. */
const splices = (t: Flat, n: number): boolean => t.type[n] === "call" && nameOf(t, n) === "unquote_splicing";

/** A do-block is one more argument, a keyword list (`[do: …, else: …]`). */
export const arityOf = (t: Flat, call: number): number | null => {
    const args = argsOf(t, call);
    if (args.some((a) => splices(t, a))) return null;
    return args.length + (doBlockOf(t, call) >= 0 ? 1 : 0);
};

export const option = (t: Flat, call: number, key: string): number => keyword(t, argsOf(t, call), key);

export const keyword = (t: Flat, nodes: readonly number[], key: string): number => {
    const kws = nodes.filter((a) => t.type[a] === "keywords").pop();
    const pair =
        kws === undefined
            ? undefined
            : namedChildren(t, kws).find((p) => {
                  const k = child(t, p, "key");
                  return k >= 0 && textOf(t, k).replace(/:\s*$/, "") === key;
              });
    return pair === undefined ? -1 : child(t, pair, "value");
};

/** `name`: its name token; `arities`: defaults give several. */
export type Head = { name: number; arities: number[] };

const headOf = (t: Flat, def: number): Head | null => {
    const first = argsOf(t, def)[0];
    if (first === undefined) return null;
    const head = t.type[first] === "binary_operator" && opOf(t, first) === "when" ? child(t, first, "left") : first;
    if (head >= 0 && t.type[head] === "identifier") return { name: head, arities: [0] };
    if (head < 0 || t.type[head] !== "call") return null;
    const target = child(t, head, "target");
    if (t.type[target] !== "identifier") return null;
    const params = argsOf(t, head);
    if (params.some((p) => splices(t, p))) return null;
    const defaults = params.filter((p) => t.type[p] === "binary_operator" && opOf(t, p) === "\\\\").length;
    return { name: target, arities: range(params.length - defaults, params.length + 1) };
};

export const defOf = (t: Flat, n: number): { kind: string; head: Head } | null => {
    const kind = t.type[n] === "call" ? nameOf(t, n) : null;
    const head = kind !== null && DEFS.has(kind) ? headOf(t, n) : null;
    return kind !== null && head ? { kind, head } : null;
};

export const defKind = (t: Flat, n: number): string | null => defOf(t, n)?.kind ?? null;

export const segmentsOf = (t: Flat, n: number): string[] | null => {
    if (n < 0) return null;
    if (t.type[n] === "alias") return textOf(t, n).replace(/\s+/g, "").split(".");
    if (t.type[n] === "identifier" && textOf(t, n) === "__MODULE__") return ["__MODULE__"];
    return t.type[n] === "dot" ? underModule(t, n) : null;
};

const underModule = (t: Flat, n: number): string[] | null => {
    const left = segmentsOf(t, child(t, n, "left"));
    const right = child(t, n, "right");
    if (!left || left[0] !== "__MODULE__" || right < 0 || t.type[right] !== "alias") return null;
    return [...left, ...textOf(t, right).replace(/\s+/g, "").split(".")];
};

export const within = (t: Flat, n: number, outer: number) => outer >= 0 && t.start[outer] <= t.start[n] && t.end[n] <= t.end[outer];

export const quoted = (t: Flat, n: number, mod: number): boolean => {
    const x = t.parent[n];
    return x >= 0 && x !== mod && ((t.type[x] === "call" && nameOf(t, x) === "quote") || quoted(t, x, mod));
};

const outOfParens = (t: Flat, n: number): number => (t.type[t.parent[n]] === "block" && namedChildren(t, t.parent[n]).length === 1 ? outOfParens(t, t.parent[n]) : n);

const piped = (t: Flat, n: number): boolean => {
    const x = outOfParens(t, n);
    return t.field[x] === "right" && opOf(t, t.parent[x]) === "|>";
};

/** A pipe passes one more argument. */
export const arityAt = (t: Flat, call: number): number | null => {
    const a = arityOf(t, call);
    return a === null ? null : a + (piped(t, call) ? 1 : 0);
};

/** `&…/2`, when a `/` is right inside `&`. */
export const captured = (t: Flat, slash: number): number | null => {
    const right = child(t, slash, "right");
    return opOf(t, slash) === "/" && opOf(t, t.parent[slash]) === "&" && t.type[right] === "integer" ? Number(textOf(t, right)) : null;
};

/** Whether a quote runs its `unquote`s where it is built: `bind_quoted:` leaves them in the template, unless `unquote: true` says otherwise. */
export const unquotes = (t: Flat, quote: number): boolean => {
    const on = option(t, quote, "unquote");
    return argsOf(t, quote).every((a) => t.type[a] === "keywords") && (on >= 0 ? textOf(t, on) === "true" : option(t, quote, "bind_quoted") < 0);
};

/** `live_view` in `use MyAppWeb, :live_view`, for a `__using__` dispatching on it. */
export const whichOf = (t: Flat, use: number): string | null => {
    const a = argsOf(t, use)[1];
    return a !== undefined && t.type[a] === "atom" ? textOf(t, a).slice(1) : null;
};
