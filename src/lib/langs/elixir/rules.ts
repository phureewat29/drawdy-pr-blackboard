import type { Role, RulesImport, RuleTable } from "../../engine/rule-table.ts";
import { child, namedChildren, nodesWhere, textOf, type Flat } from "../../engine/syntax.ts";
import { perTree } from "../../core/memo.ts";
import { lastPart } from "../../core/text.ts";
import { STRUCTURAL } from "./names.ts";
import { argsOf, defKind, defOf, MODULES, nameOf, opOf, option } from "./nodes.ts";

/** `to: M`, `to: __MODULE__.M`; -1 for none. */
export const delegateOf = (t: Flat, n: number): number => {
    const v = t.type[t.parent[n]] === "dot" && t.field[n] === "right" ? t.parent[n] : n;
    const call = t.parent[t.parent[t.parent[t.parent[v]]]];
    return t.type[t.parent[v]] === "pair" && nameOf(t, call) === "defdelegate" && option(t, call, "to") === v ? call : -1;
};

const SKIP: Role = { kind: "skip" };

/** Each `import M, only: [f: 1]` entry, as an import of `f` from M at its keyword. */
const importsOf = (t: Flat): RulesImport[] =>
    nodesWhere(t, (n) => nameOf(t, n) === "import").flatMap((n) => {
        const only = option(t, n, "only");
        return (t.type[only] === "list" ? namedChildren(t, only) : [])
            .flatMap((kws) => (t.type[kws] === "keywords" ? namedChildren(t, kws) : []))
            .map((pair): RulesImport => {
                const key = child(t, pair, "key");
                const name = textOf(t, key).replace(/:\s*$/, "");
                return { local: name, spec: textOf(t, argsOf(t, n)[0]), level: 0, name, node: key, bind: -1, stmt: n };
            });
    });

/** `f(…)`; `def f(…)`'s own name; `@doc "…"`'s attribute. */
const calleeRole = (t: Flat, n: number, call: number): Role => {
    const head = opOf(t, t.parent[call]) === "when" ? t.parent[t.parent[call]] : t.parent[call];
    if (defOf(t, t.parent[head])?.head.name === n) return { kind: "decl" };
    return STRUCTURAL.has(textOf(t, n)) || opOf(t, t.parent[call]) === "@" ? SKIP : { kind: "bare", expr: call };
};

const role = (t: Flat, n: number): Role => {
    const p = t.parent[n];
    const f = t.field[n];
    if (t.type[n] === "alias" || textOf(t, n) === "__MODULE__") return delegateOf(t, n) >= 0 ? { kind: "bare", expr: n } : SKIP;
    if (t.type[p] === "call" && f === "target") return calleeRole(t, n, p);
    // `M.f(…)`, `M.f`.
    if (t.type[p] === "dot" && f === "right" && t.field[p] === "target") return { kind: "member", receiver: child(t, p, "left"), expr: t.parent[p] };
    // `x |> f`, `&f/2`.
    if ((f === "right" && opOf(t, p) === "|>") || (f === "left" && opOf(t, p) === "/" && opOf(t, t.parent[p]) === "&")) return { kind: "bare", expr: n };
    return SKIP;
};

export const ELIXIR_RULES: RuleTable = {
    unit: (t, capture, node) => {
        const first = argsOf(t, node)[0];
        if (capture === "definition.module" && /^def(module|protocol)$/.test(nameOf(t, node) ?? "") && t.type[first] === "alias") return { kind: "class", nameNode: first, outer: node };
        const def = capture === "definition.function" ? defOf(t, node) : null;
        return def ? { kind: "function", nameNode: def.head.name, outer: node } : null;
    },
    // A `defimpl P, for: T` block, and a module not named by an alias (`defmodule __MODULE__.State`), hold their functions as a module does, though `tags.scm` leaves them out.
    extraUnits: (t) =>
        nodesWhere(t, (n) => MODULES.has(nameOf(t, n) ?? "")).flatMap((n) => {
            const first = argsOf(t, n)[0];
            return first !== undefined && (nameOf(t, n) === "defimpl" || t.type[first] !== "alias") ? [{ kind: "class" as const, nameNode: first, outer: n, node: n }] : [];
        }),
    // A function's clauses written one after another, `def f(0)` then `def f(n)`, are one unit.
    continues: (t, previous, node) => defKind(t, previous) !== null && defKind(t, node) !== null,
    // `defmodule Phoenix.URL`, `defimpl P for List`, `URL.validate()`; a protocol implementation's function, or one of a module whose name is computed, by its name alone.
    cardName: (t, u, parent) => {
        const kind = nameOf(t, u.node) ?? "";
        const target = option(t, u.node, "for");
        if (MODULES.has(kind)) return `${kind} ${u.name}${kind === "defimpl" && target >= 0 ? ` for ${textOf(t, target)}` : ""}`;
        return parent && nameOf(t, parent.node) !== "defimpl" && /^[\w.]+$/.test(parent.name) ? `${lastPart(parent.name)}.${u.name}()` : `${u.name}()`;
    },
    scope: () => null,
    binds: () => undefined,
    identifiers: new Set(["identifier", "alias"]),
    role,
    // `&f/2` is a value, called later if at all.
    isCallee: (t, e) => t.type[e] === "call" || opOf(t, t.parent[e]) === "|>",
    isType: () => false,
    imports: perTree(importsOf),
};
