/**
 * A call names a function by module, name and arity, all fixed when the code compiles. `M.f(…)` links where M expands
 * to a module one file read defines, in an `.ex` a Mix environment of the caller's project compiles with the caller.
 * `f(…)` in a function links to the module's own `f/n` (an import of the same name and arity fails to compile), else
 * to the one import that gives a public `f/n`. A macro, a guard, a protocol's function, or a function defined only
 * inside `if`, a loop or another macro's block is no target.
 */

import type { RulesSite } from "../../engine/rule-table.ts";
import { child, childOfType, textOf, type Flat } from "../../engine/syntax.ts";
import { named, type Resolver, type Unit } from "../../engine/pack.ts";
import { createContext } from "./context.ts";
import { createMix } from "./mix.ts";
import type { File } from "./model.ts";
import { arityAt, captured, opOf, option, segmentsOf, within } from "./nodes.ts";
import { outline, type Mod } from "./outline.ts";
import { delegateOf } from "./rules.ts";
import { createScope } from "./scope.ts";
import { createUses } from "./uses.ts";

/** Its own name, or the atom `as:` gives; "" for anything else. */
const delegatedName = (t: Flat, call: number, own: string): string => {
    const as = option(t, call, "as");
    if (as < 0) return own;
    return t.type[as] === "atom" ? textOf(t, as).slice(1) : "";
};

/** `at`: the node whose code it runs as: a capture's `&`, a call, or a name a pipe passes into. */
const callShape = (t: Flat, n: number, call: number, slash: number, capture: boolean): { arity: number; at: number } | null => {
    if (capture) {
        const arity = captured(t, slash);
        return arity === null ? null : { arity, at: t.parent[slash] };
    }
    if (t.type[call] === "call") {
        const arity = arityAt(t, call);
        return arity === null ? null : { arity, at: call };
    }
    return opOf(t, t.parent[n]) === "|>" ? { arity: 1, at: n } : null;
};

const enclosing = (m: Mod | null): Mod[] => (m ? [m, ...enclosing(m.parent)] : []);

const program: Resolver["program"] = (files, ctx) => {
    const elixir = files.map((f): File => ({ units: f.unitByNode, path: f.path, t: f.flat, o: outline(f.flat) }));
    const fileOf = new Map(files.map((f, i) => [f, elixir[i]]));
    const uses = createUses(elixir, createMix(elixir, ctx));
    const scope = createScope(uses);
    const { contextOf } = createContext(uses, scope);
    const { unmark, publicFunction } = uses;

    /** `defdelegate f(a), to: M, as: :g` calls M.g/1. */
    const delegate = (file: File, n: number): Unit | null => {
        const { t, o } = file;
        const call = delegateOf(t, n);
        if (o.odd(o.modAround(call))) return null;
        const def = o.defAt.get(call);
        const segs = segmentsOf(t, option(t, call, "to"));
        const name = def && delegatedName(t, call, def.name);
        if (!def || !segs || !name) return null;
        const seen = o.visible(call, t.start[call]);
        return publicFunction(file, o.moduleName(segs, seen, call), seen, name, Math.max(...def.arities));
    };

    /** `import M, only: [f: 1]` names M.f/1, where the import is code its module runs. */
    const importEntry = (file: File, n: number, fn: string): Unit | null => {
        const { t, o } = file;
        const value = child(t, t.parent[n], "value");
        // `import A.{B, C}, only: […]` names two modules: neither.
        const ds = o.dirs.filter((d) => d.kind === "import" && within(t, n, d.node));
        return ds.length === 1 && t.type[value] === "integer" && contextOf(file, ds[0].node) ? publicFunction(file, o.targetOf(ds[0]), o.visible(ds[0].node, ds[0].start), fn, Number(textOf(t, value))) : null;
    };

    const resolveSite = (file: File, s: RulesSite): { ref: "call" | "value" | "import"; unit: Unit | null } => {
        const { t, o } = file;
        const n = s.node;
        if (s.ref === "import") return { ref: "import", unit: importEntry(file, n, s.name) };
        if (t.type[n] === "alias" || s.name === "__MODULE__") return { ref: "call", unit: delegate(file, n) };
        const p = t.parent[n];
        const remoteCall = t.type[p] === "dot" ? t.parent[p] : -1;
        const call = remoteCall >= 0 ? remoteCall : p;
        // `&f/2`, and `&M.f/2`: `M.f` with no argument list, left of the `/`.
        const slash = remoteCall >= 0 ? t.parent[call] : p;
        const capture = (remoteCall < 0 || (t.field[call] === "left" && childOfType(t, call, "arguments") < 0)) && captured(t, slash) !== null;
        const ref = capture ? "value" : "call";
        const shape = callShape(t, n, call, slash, capture);
        const ctx = shape && contextOf(file, shape.at);
        if (!shape || !ctx) return { ref, unit: null };
        const seen = o.visible(n, t.start[n]);
        if (remoteCall < 0) return { ref, unit: scope.localFunction(file, ctx, seen, s.name, shape.arity) };
        const segs = segmentsOf(t, child(t, p, "left"));
        const mod = segs && unmark(file, o.moduleName(segs, seen, n), seen);
        // In a module's body, the module and those around it aren't compiled yet.
        if (enclosing(ctx.fun ? null : ctx.mod).some((m) => o.fullName(m) === mod)) return { ref, unit: null };
        return { ref, unit: publicFunction(file, mod, seen, s.name, shape.arity) };
    };

    // A site reaches only a unit of its own name; a `defdelegate`'s `to:` its target.
    const names = new Set(files.flatMap((f) => f.units.map((u) => u.name)));
    return (f, s) => {
        const file = fileOf.get(f);
        if (!file || (!names.has(s.name) && file.t.type[s.node] !== "alias" && s.name !== "__MODULE__")) return [];
        const { ref, unit } = resolveSite(file, s);
        return named(unit, ref);
    };
};

export const ELIXIR_RESOLVER: Resolver = { program };
