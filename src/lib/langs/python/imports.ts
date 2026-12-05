import type { RulesImport } from "../../engine/rule-table.ts";
import { getOrThrow, lookup } from "../../core/maps.ts";
import { child, namedChildren, nodesWhere, textOf, type Flat } from "../../engine/syntax.ts";
import { perTree } from "../../core/memo.ts";
import { identifiersIn } from "./nodes.ts";

/** A dotted name as Python reads it, without the spaces it may be written with. */
const dotted = (t: Flat, n: number) => textOf(t, n).replace(/\s+/g, "");

const fromModule = (t: Flat, mod: number): { spec: string; level: number } => {
    if (mod < 0) return { spec: "", level: 0 };
    if (t.type[mod] !== "relative_import") return { spec: dotted(t, mod), level: 0 };
    const prefix = namedChildren(t, mod).find((c) => t.type[c] === "import_prefix");
    const d = namedChildren(t, mod).find((c) => t.type[c] === "dotted_name");
    return { spec: d !== undefined ? dotted(t, d) : "", level: prefix !== undefined ? textOf(t, prefix).length : 0 };
};

/** `import a.b.c` binds `a`, the package; `import a.b as x`, x. */
const importStatement = (t: Flat, n: number): RulesImport[] =>
    namedChildren(t, n).flatMap((c): RulesImport[] => {
        if (t.type[c] === "dotted_name") {
            const first = identifiersIn(t, c)[0];
            return first !== undefined ? [{ local: textOf(t, first), spec: textOf(t, first), level: 0, name: null, node: -1, bind: first, stmt: n }] : [];
        }
        if (t.type[c] !== "aliased_import") return [];
        const alias = child(t, c, "alias");
        return [{ local: textOf(t, alias), spec: dotted(t, child(t, c, "name")), level: 0, name: null, node: -1, bind: alias, stmt: n }];
    });

type From = { spec: string; level: number; stmt: number };

const FROM_NAMES = lookup<(t: Flat, c: number, from: From) => RulesImport[]>({
    wildcard_import: (_, c, { spec, level, stmt }) => [{ local: "", spec, level, name: "*", node: c, bind: -1, stmt }],
    dotted_name: (t, c, { spec, level, stmt }) => {
        const last = identifiersIn(t, c).pop();
        return last !== undefined ? [{ local: textOf(t, last), spec, level, name: dotted(t, c), node: last, bind: last, stmt }] : [];
    },
    aliased_import: (t, c, { spec, level, stmt }) => {
        const last = identifiersIn(t, child(t, c, "name")).pop();
        const alias = child(t, c, "alias");
        return last !== undefined ? [{ local: textOf(t, alias), spec, level, name: dotted(t, child(t, c, "name")), node: last, bind: alias, stmt }] : [];
    },
});

const importFromStatement = (t: Flat, n: number): RulesImport[] => {
    const mod = child(t, n, "module_name");
    const { spec, level } = fromModule(t, mod);
    return namedChildren(t, n)
        .filter((c) => c !== mod)
        .flatMap((c) => FROM_NAMES(t.type[c])?.(t, c, { spec, level, stmt: n }) ?? []);
};

const IMPORT_STATEMENTS = new Map([
    ["import_statement", importStatement],
    ["import_from_statement", importFromStatement],
]);

/** In order, before any is marked as running after a `sys.path` change. */
export const importList = perTree((t: Flat): RulesImport[] => nodesWhere(t, (n) => IMPORT_STATEMENTS.has(t.type[n])).flatMap((n) => getOrThrow(IMPORT_STATEMENTS, t.type[n])(t, n)));
