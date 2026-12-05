import { CASE_IMPORTS, EXUNIT_USES, NO_ALIAS_USE } from "./names.ts";
import type { Dir, Outline } from "./outline.ts";

/** `gives`: those `name/arity` pairs, everything but `minus` and `_` names ("all"), or nothing (null). */
type Given = { gives: Set<string> | "all" | null; minus: ReadonlySet<string>; known: boolean };

const onlyGives = (only: Dir["only"]): Given["gives"] => {
    if (only === "all") return "all";
    return only === "none" ? null : (only ?? null);
};

/** A plain import or `only:` sets it; `except:` takes from what the import before gave, or from everything. */
const importOnce = (g: Given, { only, except }: Dir): Given => {
    if (only !== "all" || except === undefined) return { gives: onlyGives(only), minus: new Set(), known: only !== null };
    if (!except) return { ...g, known: false };
    if (g.gives instanceof Set) return { ...g, gives: new Set([...g.gives].filter((p) => !except.has(p))) };
    return { ...g, gives: "all", minus: g.gives ? new Set([...g.minus, ...except]) : new Set(except) };
};

/**
 * Read in order, as `elixir_import.erl` does (`only: :macros` gives no function). Unknown (false) after a `use` (but
 * one `NO_ALIAS_USE` lists), an import of a module that can't be named, or options not written literally, until an
 * import sets it again: either may import the module.
 */
export const importsGive = (o: Outline, seen: readonly Dir[], mod: string, fn: string, arity: number): boolean => {
    const start: Given = { gives: mod === "Kernel" ? "all" : null, minus: new Set(), known: true };
    const g = seen.reduceRight((g: Given, d) => {
        const name = d.named ?? (d.kind === "import" || d.kind === "use" ? o.targetOf(d) : undefined);
        const named = d.kind === "use" ? NO_ALIAS_USE.has(name ?? "") : name !== null;
        const before = named ? g : { ...g, known: false };
        return d.kind === "import" && name === mod ? importOnce(before, d) : before;
    }, start);
    const p = `${fn}/${arity}`;
    return g.known && (g.gives === "all" ? !g.minus.has(p) && !fn.startsWith("_") : !!g.gives?.has(p));
};

const CASE_FUNCTIONS = ["describe/2", "test/1", "test/2", "test/3"];

const importsAt = (d: Dir, modules: string): Dir[] =>
    modules.split(" ").map((named) => ({ ...d, kind: "import", named, only: named === "ExUnit.Case" ? new Set(CASE_FUNCTIONS) : "all" }));

export const exunitImports = (d: Dir, used: string): Dir[] | undefined => {
    const modules = EXUNIT_USES.get(used);
    return modules === undefined ? undefined : importsAt(d, modules);
};

export const caseImports = (d: Dir): Dir[] => importsAt(d, CASE_IMPORTS);
