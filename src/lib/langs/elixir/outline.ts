/**
 * Code inside `quote` is a template for another module: none of it is read here. Aliases are lexical: a directive
 * reaches the statements after it in its block, and blocks inside those. A nested `defmodule A.B` aliases A for the
 * code after it and in its own body.
 */

import { getOrMake, pushTo } from "../../core/maps.ts";
import { perObject, perTree } from "../../core/memo.ts";
import { child, namedChildren, textOf, type Flat } from "../../engine/syntax.ts";
import { lastPart } from "../../core/text.ts";
import type { Unit } from "../../engine/pack.ts";
import { NO_ALIAS_USE, STDLIB, TYPESPECS } from "./names.ts";
import { argsOf, DEFS, defOf, doBlockOf, MODULES, nameOf, opOf, option, SCOPES, segmentsOf, SUB_BLOCKS, type Head } from "./nodes.ts";

export type Mod = {
    node: number;
    kind: string;
    /** `A.B`, `__MODULE__.B`, a `defimpl`'s protocol; null when computed (`defmodule unquote(x)`). */
    written: string[] | null;
    parent: Mod | null;
};

type Def = {
    node: number;
    name: string;
    arities: number[];
    kind: string;
    mod: Mod;
    /** A statement of its module's body, not one inside `if`, a loop or another macro's block. */
    definite: boolean;
};

/** Functions a call by name may reach; `defdelegate` defines one. */
export const FUNCTIONS: ReadonlySet<string> = new Set(["def", "defp", "defdelegate"]);
export const PUBLIC: ReadonlySet<string> = new Set(["def", "defdelegate"]);

/** All of `kinds` and one unit, one of them `definite`: the function exists whatever a loop or an `if` around another adds. */
export const unitOfDefs = (units: ReadonlyMap<number, Unit>, defs: readonly Def[], kinds: ReadonlySet<string>): Unit | null => {
    const found = new Set(defs.map((d) => units.get(d.node)));
    const [u] = found;
    return u && found.size === 1 && defs.some((d) => d.definite) && defs.every((d) => kinds.has(d.kind)) ? u : null;
};

export type Dir = {
    kind: string;
    node: number;
    scope: number;
    start: number;
    end: number;
    /** `alias A.B` binds B. */
    as?: string;
    /** Null when no alias names it (an atom, a variable). */
    target: string[] | null;
    /** A nested `defmodule`'s, for its alias. */
    mod?: Mod;
    /** The `name/arity` pairs, everything, or no function; null when not written literally. */
    only?: Set<string> | "all" | "none" | null;
    /** The pairs it takes from what the import before it gave; null when not written literally. */
    except?: Set<string> | null;
    /** The module a directive a `use` injects names (`use ExUnit.Case` imports ExUnit.Assertions); "" where it can't be read. */
    named?: string;
};

/** A `use` standing for what it injects, unknown (`named` a module no file read, or ""): after it no import of ExUnit's is known. */
export const standIn = (node: number, named: string): Dir => ({ kind: "use", node, scope: -1, start: 0, end: 0, target: null, named });

export type Outline = {
    mods: Mod[];
    modAt: Map<number, Mod>;
    defAt: Map<number, Def>;
    defsOf: Map<Mod, Map<string, Def[]>>;
    dirs: Dir[];
    /** The directives a node sees at an offset, latest first. */
    visible: (n: number, at: number) => Dir[];
    /** Null when the file can't tell it. */
    fullName: (m: Mod) => string | null;
    targetOf: (d: Dir) => string | null;
    moduleName: (segs: readonly string[], seen: readonly Dir[], n: number) => string | null;
    /** Innermost; null at a file's top level. */
    modAround: (n: number) => Mod | null;
    /** A module, or one around it, defines with a qualified `Kernel.defmodule`, `Kernel.def`, …, which this outline doesn't read (null: the file's top level does): no name in it is known. */
    odd: (m: Mod | null) => boolean;
};

/** A literal `[f: 1, g: 2]` as `f/1` and `g/2`; null for anything else. */
const pairs = (t: Flat, list: number): Set<string> | null => {
    if (t.type[list] !== "list") return null;
    const lists = namedChildren(t, list);
    if (lists.some((kws) => t.type[kws] !== "keywords")) return null;
    const ps = lists.flatMap((kws) => namedChildren(t, kws));
    if (ps.some((p) => t.type[child(t, p, "value")] !== "integer")) return null;
    return new Set(ps.map((p) => `${textOf(t, child(t, p, "key")).replace(/:\s*$/, "")}/${textOf(t, child(t, p, "value"))}`));
};


const onlyOf = (t: Flat, call: number): Dir["only"] => {
    // Options not written as one keyword list (`import M, [only: …]`) can't be read.
    if (argsOf(t, call).slice(1).some((a) => t.type[a] !== "keywords")) return null;
    const only = option(t, call, "only");
    const word = t.type[only] === "atom" ? textOf(t, only) : "";
    if (only < 0 || word === ":functions") return "all";
    if (word === ":macros") return "none";
    // `only: :sigils` gives the sigils' functions, which no reading here follows (`except:` after it takes from them).
    return word ? null : pairs(t, only);
};

/** `alias A.{B, C}` is one per module; `alias :ets, as: E` binds E to no module; `require` binds a name only with `as:`. */
export const directivesOf = (t: Flat, call: number, scope: number): Dir[] => {
    const kind = nameOf(t, call) ?? "";
    const first = argsOf(t, call)[0];
    if (!/^(alias|require|import|use)$/.test(kind) || first === undefined) return [];
    const at = { kind, node: call, scope, start: t.start[call], end: t.end[call] };
    const targets = targetsOf(t, first);
    if (kind === "import") {
        const only = onlyOf(t, call);
        const except = option(t, call, "except");
        return targets.map((target) => ({ ...at, target, only, ...(except >= 0 ? { except: pairs(t, except) } : {}) }));
    }
    if (kind === "use") return targets.map((target) => ({ ...at, target }));
    const as = option(t, call, "as");
    if (as >= 0) return targets.length === 1 && t.type[as] === "alias" ? [{ ...at, as: textOf(t, as), target: targets[0] }] : [];
    return kind === "alias" ? targets.flatMap((target) => (target ? [{ ...at, as: target[target.length - 1], target }] : [])) : [];
};

/** `A.{B, C}` writes several; null for one no alias names. `import :lists` names an Erlang module, which imports nothing of an Elixir one. */
const targetsOf = (t: Flat, first: number): (string[] | null)[] => {
    const right = t.type[first] === "dot" ? child(t, first, "right") : -1;
    if (t.type[right] !== "tuple") return [segmentsOf(t, first) ?? (t.type[first] === "atom" ? [textOf(t, first)] : null)];
    const base = segmentsOf(t, child(t, first, "left"));
    return namedChildren(t, right).map((c) => {
        const segs = segmentsOf(t, c);
        return base && segs ? [...base, ...segs] : null;
    });
};

/** A definition's head (`defmacro use(module, opts)`), or in a typespec (`@spec import(t) :: t`). Another attribute's value is code: `@mod alias(Foo.Bar)` aliases. */
const notDirective = (t: Flat, n: number): boolean => {
    const at = (x: number): boolean => {
        if (x < 0 || SCOPES.has(t.type[x])) return false;
        if (opOf(t, x) === "@" && TYPESPECS.has(nameOf(t, child(t, x, "operand")) ?? "")) return true;
        const def = defOf(t, x);
        return (def !== null && t.parent[def.head.name] === n) || at(t.parent[x]);
    };
    return at(t.parent[n]);
};

const scopeAround = (t: Flat, x: number): number => (x >= 0 && (t.type[x] === "block" || !SCOPES.has(t.type[x])) ? scopeAround(t, t.parent[x]) : x);

/** `M.defmodule(…)`, `M.def(…)`: Kernel's, unless M names another module. */
const qualifiedDefines = (t: Flat, n: number): boolean => {
    const target = t.type[n] === "call" ? child(t, n, "target") : -1;
    const right = t.type[target] === "dot" ? child(t, target, "right") : -1;
    const defines = right >= 0 ? textOf(t, right) : "";
    return DEFS.has(defines) || MODULES.has(defines) || /^(use|def(struct|exception|overridable))$/.test(defines);
};

type Structure = Pick<Outline, "mods" | "modAt" | "defAt" | "defsOf" | "dirs"> & { qualified: number[] };

const structureOf = (t: Flat): Structure => {
    const s: Structure = { mods: [], modAt: new Map(), defAt: new Map(), defsOf: new Map(), dirs: [], qualified: [] };
    /** A nested module's directive reaches its own body; one in parentheses or arguments also reaches the code after them, where its names are unknown. */
    const place = (n: number, ds: readonly Dir[]) => {
        if (ds.length === 0) return;
        const scope = t.parent[n];
        const inScope = SCOPES.has(t.type[scope]);
        const reach = scopeAround(t, scope);
        ds.forEach((d) => {
            if (inScope || d.kind === "nested") s.dirs.push(inScope ? d : { ...d, scope: doBlockOf(t, n) });
            if (reach !== scope && reach >= 0) s.dirs.push({ ...d, kind: d.kind === "nested" ? "alias" : d.kind, scope: reach, end: t.end[n], target: null });
        });
    };
    const open = (n: number, kind: string, parent: Mod | null): Mod => {
        const written = segmentsOf(t, argsOf(t, n)[0] ?? -1);
        const m: Mod = { node: n, kind, written, parent };
        s.mods.push(m);
        s.modAt.set(n, m);
        // A nested module aliases its first part; `defprotocol` is a `defmodule` too; `defimpl` computes its name, which aliases nothing.
        if (kind !== "defimpl" && parent && written && !/^(__MODULE__|Elixir)$/.test(written[0])) place(n, [{ kind: "nested", node: n, scope: t.parent[n], start: t.start[n], end: t.start[n], as: written[0], target: written, mod: m }]);
        return m;
    };
    const define = (n: number, kind: string, head: Head, mod: Mod) => {
        const d: Def = { node: n, name: textOf(t, head.name), arities: head.arities, kind, mod, definite: t.parent[n] === doBlockOf(t, mod.node) };
        s.defAt.set(n, d);
        pushTo(getOrMake(s.defsOf, mod, () => new Map<string, Def[]>()), d.name, d);
    };
    /** Gives the module its children are in. */
    const read = (n: number, kind: string, around: Mod | null): Mod | null => {
        if (MODULES.has(kind)) return open(n, kind, around);
        const def = around ? defOf(t, n) : null;
        if (around && def) {
            define(n, def.kind, def.head, around);
            return around;
        }
        if (!notDirective(t, n)) place(n, directivesOf(t, n, t.parent[n]));
        return around;
    };
    const visit = (n: number, around: Mod | null) => {
        const kind = t.type[n] === "call" ? nameOf(t, n) : null;
        if (kind === "quote") return;
        if (qualifiedDefines(t, n)) s.qualified.push(n);
        const mod = kind ? read(n, kind, around) : around;
        // hot path: every node outside `quote`; as `children(t, n).forEach` the outline took 10% longer (3 of 29 ms on the corpus's 611 Elixir files).
        for (let c = t.first[n]; c >= 0; c = t.next[c]) visit(c, mod);
    };
    visit(0, null);
    return s;
};

/** A name no alias reaches. After a `use`, a name in full may start with a name it aliases: marked `?`, for the resolver to take only from the project's own namespace. */
const unaliased = (segs: readonly string[], afterUse: boolean): string | null => {
    if (!afterUse || STDLIB.has(segs[0])) return segs.join(".");
    return segs.length < 2 ? null : `?${segs.join(".")}`;
};

const namesOf = (t: Flat, { modAt, dirs, qualified }: Structure): Pick<Outline, "visible" | "fullName" | "targetOf" | "moduleName" | "modAround" | "odd"> => {
    const dirsIn = new Map<number, Dir[]>();
    dirs.forEach((d) => pushTo(dirsIn, d.scope, d));
    /** Latest first: those ended by `at` in each scope above `n`, nearest first, but a scope reached from one of its sub-blocks. */
    const visible = (n: number, at: number): Dir[] => {
        const out: Dir[] = [];
        // hot path: asked at every call; as a flatMap over `ancestors`, Elixir's resolve took 10 to 14% more CPU on the corpus, either side first.
        for (let s = t.parent[n], prev = n; s >= 0; prev = s, s = t.parent[s]) {
            const ds = dirsIn.get(s);
            if (!ds || SUB_BLOCKS.has(t.type[prev])) continue;
            // hot path: a scope's directives, latest first; as `filter` and `reverse`, `visible` took 31 to 47% longer at the corpus's 23,755 Elixir calls.
            for (let i = ds.length - 1; i >= 0; i--) if (ds[i].end <= at) out.push(ds[i]);
        }
        return out;
    };
    const modAround = (n: number): Mod | null => {
        const x = t.parent[n];
        return x < 0 ? null : (modAt.get(x) ?? modAround(x));
    };
    const join = (base: string | null, rest: readonly string[]) => (base ? [base, ...rest].join(".") : null);

    // Nested in another, the outer's name and its own as written (`Kernel.defmodule`); at the top, its alias expanded.
    const fullName: (m: Mod) => string | null = perObject(null, (m: Mod): string | null => {
        const w = m.written;
        if (m.kind === "defimpl" || !w) return null;
        if (w[0] === "Elixir") return join(w[1] ?? null, w.slice(2));
        if (w[0] === "__MODULE__") return join(m.parent && fullName(m.parent), w.slice(1));
        return m.parent ? join(fullName(m.parent), w) : moduleName(w, visible(m.node, t.start[m.node]), m.node);
    });
    // `alias __MODULE__` binds the module's last part.
    const asOf = (d: Dir): string | undefined => {
        const m = d.as === "__MODULE__" ? modAround(d.node) : null;
        if (!m) return d.as;
        const full = fullName(m);
        return full === null ? undefined : lastPart(full);
    };
    const targetOf: (d: Dir) => string | null = perObject(null, (d: Dir): string | null => {
        if (d.kind === "nested" && d.mod && d.as) return join(d.mod.parent && fullName(d.mod.parent), [d.as]);
        return d.target && moduleName(d.target, visible(d.node, d.start), d.node);
    });
    const opaque = (d: Dir) => !NO_ALIAS_USE.has(targetOf(d) ?? "");

    // The first part through the latest alias of it, unless a `use` came between; with no alias, as written, unless a `use` came before and it is one part, not the standard library's.
    const moduleName = (segs: readonly string[], seen: readonly Dir[], n: number): string | null => {
        if (segs[0] === "Elixir") return join(segs[1] ?? null, segs.slice(2));
        if (segs[0] === "__MODULE__") {
            const m = modAround(n);
            return join(m && fullName(m), segs.slice(1));
        }
        // Directives in order, latest first: `opaque` and `asOf` are asked lazily, in this order.
        const through = (i: number, afterUse: boolean): string | null => {
            const d = seen[i];
            if (d === undefined) return unaliased(segs, afterUse);
            if (d.kind === "use") return through(i + 1, afterUse || opaque(d));
            if (d.as !== undefined && asOf(d) === segs[0]) return afterUse ? null : join(targetOf(d), segs.slice(1));
            return through(i + 1, afterUse);
        };
        return through(0, false);
    };

    const odds = new Set(
        qualified
            .filter((n) => {
                const segs = segmentsOf(t, child(t, child(t, n, "target"), "left"));
                const m = segs && moduleName(segs, visible(n, t.start[n]), n);
                return !m || m === "Kernel" || m.startsWith("?");
            })
            .map(modAround)
    );
    const odd = (m: Mod | null): boolean => odds.has(null) || (!!m && (odds.has(m) || odd(m.parent)));
    return { visible, fullName, targetOf, moduleName, modAround, odd };
};

const outlineOf = (t: Flat): Outline => {
    const s = structureOf(t);
    return { mods: s.mods, modAt: s.modAt, defAt: s.defAt, defsOf: s.defsOf, dirs: s.dirs, ...namesOf(t, s) };
};

export const outline = perTree(outlineOf);

export const defsNamed = (o: Outline, m: Mod | null, name: string, arity: number): Def[] => ((m ? o.defsOf.get(m)?.get(name) : undefined) ?? []).filter((d) => d.arities.includes(arity));
