/** One subject, since each needs the other: a module name written after a `use` (`?A.B`) is known only once the uses in scope are read, and a quote's directives name modules the same way. */

import { isEqual } from "../../../vendor/es-toolkit.ts";
import { groupToMap } from "../../core/maps.ts";
import { mapAllOrNull } from "../../core/lists.ts";
import { perKey } from "../../core/memo.ts";
import { child, childOfType, namedChildren, subtree, textOf, type Flat } from "../../engine/syntax.ts";
import { firstPart, lastPart } from "../../core/text.ts";
import type { Unit } from "../../engine/pack.ts";
import { caseImports, exunitImports } from "./imports.ts";
import { foldersOf, type Mix } from "./mix.ts";
import type { File, Injected, ReadModule } from "./model.ts";
import { CUSTOM_OPS, FUNCTIONS_ONLY, KERNEL_SIGILS, NO_ALIAS_USE, TYPESPECS } from "./names.ts";
import { argsOf, arityOf, DEFS, doBlockOf, nameOf, opOf, option, quoted, segmentsOf, statementsOf, whichOf } from "./nodes.ts";
import { defsNamed, directivesOf, FUNCTIONS, PUBLIC, standIn, unitOfDefs, type Dir, type Mod } from "./outline.ts";

const DIRECTIVES: ReadonlySet<string> = new Set(["alias", "require", "import", "use"]);
const DEF_ONLY: ReadonlySet<string> = new Set(["def"]);

/** A statement `use ExUnit.CaseTemplate` makes one; null where another `use` in it may define its `__using__`. */
const caseTemplate = ({ t, o }: File, mod: Mod): boolean | null => {
    const body = doBlockOf(t, mod.node);
    const uses = o.dirs.filter((d) => d.kind === "use" && o.modAround(d.node) === mod).map((d) => ({ node: d.node, used: o.targetOf(d) ?? "" }));
    const template = uses.findIndex((u) => u.used === "ExUnit.CaseTemplate" && t.parent[u.node] === body);
    return uses.some((u, i) => i !== template && (u.used === "ExUnit.CaseTemplate" || !NO_ALIAS_USE.has(u.used))) ? null : template >= 0;
};

const usingBlocks = ({ t, o }: File, mod: Mod): number[] => subtree(t, mod.node).filter((n) => nameOf(t, n) === "using" && o.modAround(n) === mod && !quoted(t, n, mod.node));

/** `apply(__MODULE__, which, [])` of its parameter alone. */
const appliesParam = (t: Flat, block: number): boolean => {
    const all = statementsOf(t, block);
    const head = argsOf(t, block)[0] ?? -1;
    const param = argsOf(t, opOf(t, head) === "when" ? child(t, head, "left") : head)[0] ?? -1;
    const args = all.length === 1 && nameOf(t, all[0]) === "apply" ? argsOf(t, all[0]) : [];
    const [m, f, a] = args;
    return args.length === 3 && textOf(t, m) === "__MODULE__" && t.type[f] === "identifier" && t.type[param] === "identifier" && textOf(t, f) === textOf(t, param) && textOf(t, a) === "[]";
};

const returnedQuote = ({ t, o }: File, mod: Mod, name: string, kinds: ReadonlySet<string>): number => {
    const fns = defsNamed(o, mod, name, 0);
    const last = fns.length === 1 && kinds.has(fns[0].kind) ? (statementsOf(t, fns[0].node).pop() ?? -1) : -1;
    return nameOf(t, last) === "quote" ? last : -1;
};

/** What a way injects, wherever its directives stand. */
const shapeOf = (w: Injected) => ({ dirs: w.dirs.map((d) => [d.kind, d.named, d.only instanceof Set ? [...d.only] : d.only, d.except && [...d.except]]), aliases: [...w.aliases] });

/** One way of injecting, or where clauses or blocks differ, all of their directives with ExUnit's names unknown after them. */
const merged = (mod: Mod, ways: readonly Injected[]): Injected => {
    const first = shapeOf(ways[0]);
    if (ways.every((w) => isEqual(shapeOf(w), first))) return ways[0];
    return { dirs: [...ways.flatMap((w) => w.dirs), standIn(mod.node, "")], aliases: new Set(ways.flatMap((w) => [...w.aliases])) };
};

const NOTHING: Injected = { dirs: [], aliases: new Set() };

const withDirs = (w: Injected, dirs: readonly Dir[]): Injected => ({ ...w, dirs: [...w.dirs, ...dirs] });

/** One keyword list of data (a `use` passes its options as code to the `__using__` read, or an atom; another directive runs them, where an `unquote` may splice one), and an `as:` alias. */
const optionsRead = (t: Flat, s: number, name: string, data: (n: number) => boolean): boolean => {
    const opts = argsOf(t, s).slice(1);
    if (opts.length > 1) return false;
    const [opt] = opts;
    const as = option(t, s, "as");
    const read = opt === undefined || (t.type[opt] === "keywords" && (name === "use" || data(opt))) || (name === "use" && t.type[opt] === "atom");
    return read && (as < 0 || t.type[as] === "alias");
};

export const createUses = (elixir: readonly File[], mix: Mix) => {
    const { projectOf, envsOf, compiledIn, rootsOf, reaches } = mix;
    const index: Map<string, ReadModule[]> = groupToMap(
        elixir.flatMap((file) =>
            file.o.mods.flatMap((mod) => {
                const name = file.o.fullName(mod);
                return name && !file.o.odd(mod) ? [{ name, file, mod }] : [];
            })
        ),
        (r) => r.name
    );

    /** Every module a `use` in scope names, wherever it is defined, with the atom the `use` passes. */
    const usedModules = (file: File, seen: readonly Dir[]) =>
        seen.flatMap((d) => {
            const used = d.kind === "use" ? (file.o.targetOf(d)?.replace(/^\?/, "") ?? "") : "";
            return NO_ALIAS_USE.has(used) ? [] : (index.get(used) ?? []).map((r) => ({ r, which: whichOf(file.t, d.node) }));
        });

    /** `?A.B` is A.B where A is the caller's project's own namespace, which no `use` read in scope aliases. A `use` of a module no file read may alias it too: a limit of this reading. */
    const unmark = (from: File, name: string | null, seen: readonly Dir[]): string | null => {
        if (!name?.startsWith("?")) return name;
        const first = firstPart(name.slice(1));
        const p = projectOf(from.path);
        const aliased = usedModules(from, seen).some(({ r, which }) => {
            const a = injectedBy(r, which)?.aliases;
            return !a || a.has(first);
        });
        return p !== null && rootsOf(p).has(first) && !aliased ? name.slice(1) : null;
    };

    /** The one module of a name in the caller's Mix project, any file of its folders a rival. */
    const oneOfProject = (from: File, written: string | null, seen: readonly Dir[]): ReadModule | null => {
        const name = unmark(from, written, seen);
        const folders = foldersOf(projectOf(from.path));
        const list = (index.get(name ?? "") ?? []).filter((x) => x.file === from || folders.some((d) => x.file.path.startsWith(d ? `${d}/` : "")) || reaches(from.path, x.file.path));
        return list.length === 1 && list[0].mod.kind === "defmodule" ? list[0] : null;
    };
    const inReach = (from: File, r: ReadModule): boolean => r.file === from || reaches(from.path, r.file.path);

    /** That one, in the caller's own file or an `.ex` some environment compiles with the caller: a copy in an example, a template or a fixture isn't the project's code. */
    const projectModule = (from: File, written: string | null, seen: readonly Dir[]): ReadModule | null => {
        const r = oneOfProject(from, written, seen);
        return r && inReach(from, r) ? r : null;
    };

    /** A module a `use` names: a project module, or one no environment compiles (a case template a test helper requires). */
    const usedModule = (from: File, written: string | null, seen: readonly Dir[]): ReadModule | null => {
        const r = oneOfProject(from, written, seen);
        const p = projectOf(from.path);
        return r && (inReach(from, r) || (p !== null && !!envsOf(p) && compiledIn(p, r.file.path).length === 0)) ? r : null;
    };

    const publicFunction = (from: File, name: string | null, seen: readonly Dir[], fn: string, arity: number): Unit | null => {
        const r = projectModule(from, name, seen);
        return r && unitOfDefs(r.file.units, defsNamed(r.file.o, r.mod, fn, arity), PUBLIC);
    };

    const useTarget = perKey(null, (file: File, d: Dir): ReadModule | null => usedModule(file, file.o.targetOf(d), file.o.visible(d.node, d.start)));

    /**
     * `which`: the atom the `use` passes. Read from every `defmacro __using__`, or for a case template from `use
     * ExUnit.Case` and every `using` block, which must be statements of its body. Each must return a quote, or for a
     * `__using__(which)` `apply(__MODULE__, which, [])`: then the function the atom names (Phoenix's `use MyAppWeb,
     * :live_view`). A module's one entry of `index` stands for it.
     */
    const injectedBy: (r: ReadModule, which: string | null) => Injected | null = perKey(null, ({ file, mod }: ReadModule, which: string | null): Injected | null => {
        const template = caseTemplate(file, mod);
        if (template === null) return null;
        const ways = template ? templateWays(file, mod) : usingWays(file, mod, which);
        return ways && merged(mod, ways);
    });
    const templateWays = (file: File, mod: Mod): Injected[] | null => {
        const body = doBlockOf(file.t, mod.node);
        const blocks = usingBlocks(file, mod);
        if (defsNamed(file.o, mod, "__using__", 1).length > 0 || blocks.some((n) => file.t.parent[n] !== body)) return null;
        const fresh: Injected = { dirs: caseImports(standIn(mod.node, "")), aliases: new Set() };
        return blocks.length === 0 ? [fresh] : mapAllOrNull(blocks, (n) => readReturned(file, mod, n, null, fresh));
    };
    const usingWays = (file: File, mod: Mod, which: string | null): Injected[] | null => {
        const defs = defsNamed(file.o, mod, "__using__", 1);
        return defs.length === 0 ? null : mapAllOrNull(defs, (d) => (d.kind === "defmacro" ? readReturned(file, mod, d.node, which, NOTHING) : null));
    };

    /** What a quote, or the function `apply(__MODULE__, which, [])` names, injects after `w`; null where it can't be read. */
    const readReturned = (file: File, mod: Mod, block: number, which: string | null, w: Injected): Injected | null => {
        const last = statementsOf(file.t, block).pop() ?? -1;
        if (nameOf(file.t, last) === "quote") return readQuote(file, mod, last, w, 0);
        const q = which && appliesParam(file.t, block) ? returnedQuote(file, mod, which, DEF_ONLY) : -1;
        return q >= 0 ? readQuote(file, mod, q, w, 0) : null;
    };

    /** Modules a quote names directly read as the module reads them at the quote (`seen`), not through an alias the injected code made before (`aliases`). */
    const quoteReader = (file: File, mod: Mod, q: number, seen: readonly Dir[], aliases: ReadonlySet<string>) => {
        const { t, o } = file;
        const self = (n: number) => textOf(t, n) === "unquote(__MODULE__)";
        const resolve = (segs: string[] | null): string | null => {
            const m = segs && segs[0] !== "__MODULE__" && !aliases.has(segs[0]) ? o.moduleName(segs, seen, q) : null;
            return m?.startsWith("?") ? null : m;
        };
        // The module a quote's `M.f(…)` calls on; `unquote(__MODULE__)` is the module itself.
        const receiverOf = (left: number): string | null => {
            if (left < 0) return null;
            return self(left) ? o.fullName(mod) : resolve(segmentsOf(t, left));
        };
        // `M.f(…)`: a function of a module read, or of the standard library's that define no macro.
        const fnCall = (n: number): boolean => {
            const target = child(t, n, "target");
            const recv = receiverOf(t.type[target] === "dot" ? child(t, target, "left") : -1);
            const right = child(t, target, "right");
            const arity = arityOf(t, n);
            return !!recv && arity !== null && t.type[right] === "identifier" && (FUNCTIONS_ONLY.has(recv) || !!publicFunction(file, recv, seen, textOf(t, right), arity));
        };
        // Code no macro, `unquote` or library operator may turn into a directive: data, and calls of functions on it.
        const data = (n: number): boolean => {
            if (t.type[n] === "anonymous_function" || nameOf(t, n) === "quote" || self(n)) return true;
            if (t.type[n] === "call" && !fnCall(n)) return false;
            if (/_operator$/.test(t.type[n]) && CUSTOM_OPS.has(opOf(t, n))) return false;
            if (t.type[n] === "sigil" && !KERNEL_SIGILS.has(textOf(t, childOfType(t, n, "sigil_name")))) return false;
            return namedChildren(t, n).every(data);
        };
        return { seen, self, resolve, data };
    };
    type QuoteReader = ReturnType<typeof quoteReader>;

    /** What a quote's statements inject after `w`, in order; null where one can't be read. */
    const readQuote = (file: File, mod: Mod, q: number, w: Injected, depth: number): Injected | null => {
        const seen = file.o.visible(q, file.t.start[q]);
        return statementsOf(file.t, q).reduce<Injected | null>((acc, s) => acc && readStatement(file, mod, q, seen, s, acc, depth), w);
    };

    /** A directive that names its module directly; a definition; an attribute holding data; data, and calls of functions on it; `unquote(f())` of a function of the module returning a quote, read in place. Anything else: null. */
    const readStatement = (file: File, mod: Mod, q: number, seen: readonly Dir[], s: number, w: Injected, depth: number): Injected | null => {
        const { t } = file;
        const rd = quoteReader(file, mod, q, seen, w.aliases);
        const name = t.type[s] === "call" ? nameOf(t, s) : null;
        if (name === "unquote") return readUnquoted(file, mod, s, w, depth);
        if (name && DIRECTIVES.has(name)) return readDirective(file, mod, rd, s, name, w);
        if ((name && DEFS.has(name)) || /^def(struct|exception|overridable|impl)$/.test(name ?? "")) return w;
        if (opOf(t, s) !== "@") return rd.data(s) ? w : null;
        const operand = child(t, s, "operand");
        return t.type[operand] !== "call" || TYPESPECS.has(nameOf(t, operand) ?? "") || argsOf(t, operand).every(rd.data) ? w : null;
    };

    const readUnquoted = (file: File, mod: Mod, s: number, w: Injected, depth: number): Injected | null => {
        const first = argsOf(file.t, s)[0] ?? -1;
        const fn = nameOf(file.t, first);
        const q = fn && arityOf(file.t, first) === 0 && depth < 4 ? returnedQuote(file, mod, fn, FUNCTIONS) : -1;
        return q >= 0 ? readQuote(file, mod, q, w, depth + 1) : null;
    };

    /** As written, `A.{B, C}`, an Erlang module's atom, the module itself; null for one it can't name. */
    const namedIn = ({ t, o }: File, mod: Mod, rd: QuoteReader, s: number, name: string): (string | null)[] => {
        const first = argsOf(t, s)[0] ?? -1;
        if (rd.self(first)) return [o.fullName(mod)];
        if (t.type[first] === "atom" && (name === "import" || name === "require")) return [textOf(t, first)];
        const tuple = t.type[first] === "dot" ? child(t, first, "right") : -1;
        const base = t.type[tuple] === "tuple" ? segmentsOf(t, child(t, first, "left")) : null;
        const written = base
            ? namedChildren(t, tuple).map((c) => {
                  const segs = segmentsOf(t, c);
                  return segs && [...base, ...segs];
              })
            : [segmentsOf(t, first)];
        return written.map((segs) => rd.resolve(segs));
    };

    const readDirective = (file: File, mod: Mod, rd: QuoteReader, s: number, name: string, w: Injected): Injected | null => {
        const { t } = file;
        if (!optionsRead(t, s, name, rd.data)) return null;
        const as = option(t, s, "as");
        const named = namedIn(file, mod, rd, s, name);
        const mods = named.filter((m): m is string => !!m);
        if (mods.length !== named.length || (as >= 0 && mods.length > 1)) return null;
        const aliased = name === "alias" || as >= 0 ? { ...w, aliases: new Set([...w.aliases, ...mods.map((m) => (as >= 0 ? textOf(t, as) : lastPart(m)))]) } : w;
        // An import whose options read as no pairs (`only: :sigils`) leaves its module's names unknown (`importsGive`).
        if (name === "import") {
            const ds = directivesOf(t, s, -1);
            return ds.length === mods.length ? withDirs(aliased, ds.map((d, i) => ({ ...d, named: mods[i] }))) : null;
        }
        return name === "use" ? mods.reduce<Injected | null>((acc, used) => acc && readUse(file, rd.seen, s, used, acc), aliased) : aliased;
    };

    /** ExUnit's as the imports it makes; a module read as what its quotes inject (null where they can't be read); one no file read as it stands. */
    const readUse = (file: File, seen: readonly Dir[], s: number, used: string, w: Injected): Injected | null => {
        const known = exunitImports(standIn(s, used), used);
        if (known) return withDirs(w, known);
        if (NO_ALIAS_USE.has(used)) return w;
        if (!index.has(used)) return withDirs(w, [standIn(s, used)]);
        const r = usedModule(file, used, seen);
        const inj = r && injectedBy(r, whichOf(file.t, s));
        return inj ? { dirs: [...w.dirs, ...inj.dirs], aliases: new Set([...w.aliases, ...inj.aliases]) } : null;
    };

    const defines = (name: string): boolean => index.has(name);

    return { defines, usedModules, unmark, projectModule, publicFunction, useTarget, injectedBy };
};

export type Uses = ReturnType<typeof createUses>;
