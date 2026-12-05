/**
 * A type its file doesn't declare is provable only in the same folder (`type-names.ts`), where C#'s convention puts
 * it in a file named for it. So the reads fetch `<folder>/<Name>.cs` for each name in a changed file that may be a
 * type, and for every file read, its base types the same way, round after round; and the MSBuild files that say
 * whether its project compiles a file (`msbuild.ts`).
 */

import { uniq } from "../../../vendor/es-toolkit.ts";
import type { RulesFile } from "../../engine/rule-table.ts";
import type { ModuleContext } from "../../engine/pack.ts";
import { dirOf, inDir } from "../../core/paths.ts";
import { child, closest, type Flat, namedChildren, nodesWhere, textOf } from "../../engine/syntax.ts";
import { projectOf } from "./msbuild.ts";
import { bare, dotted, genericOf, TYPE_OR_DELEGATE } from "./nodes.ts";

const TYPE_PLACES: ReadonlySet<string> = new Set(["type_argument_list", "base_list", "primary_constructor_base_type", "typeof_expression", "type_parameter_constraint"]);

/** Whether an identifier may name a type: in a type, before `.`, or made by `new`. */
const mayBeType = (t: Flat, n: number): boolean => {
    const g = genericOf(t, n);
    const p = t.parent[g];
    if (t.type[p] === "member_access_expression") return t.field[g] === "expression";
    if (t.type[p] === "qualified_name") return t.field[g] === "qualifier";
    const x = closest(t, g, (y) => t.type[t.parent[y]] !== "nullable_type" && t.type[t.parent[y]] !== "array_type");
    const f = t.field[x];
    return f === "type" || f === "returns" || f === "right" || TYPE_PLACES.has(t.type[t.parent[x]]);
};

const baseNames = (t: Flat): string[] =>
    nodesWhere(t, (n) => t.type[n] === "base_list").flatMap((n) => {
        const first = namedChildren(t, n)[0];
        return first === undefined ? [] : [dotted(t, t.type[first] === "primary_constructor_base_type" ? child(t, first, "type") : first)[0] ?? ""];
    });

const wantsOf = (f: RulesFile, ctx: ModuleContext, changed: boolean): string[] => {
    const t = f.flat;
    const dir = dirOf(f.path);
    const declared = new Set(nodesWhere(t, (n) => TYPE_OR_DELEGATE.has(t.type[n])).map((n) => bare(textOf(t, child(t, n, "name")))));
    const named = changed ? f.sites.filter((s) => t.type[s.node] === "identifier" && mayBeType(t, s.node)).map((s) => bare(s.name)) : [];
    const typeFiles = [...named, ...baseNames(t)].filter((name) => /^[A-Z]/.test(name) && !declared.has(name)).map((name) => inDir(dir, `${name}.cs`));
    return [...(projectOf(f.path, ctx)?.want ?? []), ...typeFiles];
};

export const csharpWants = (files: readonly RulesFile[], ctx: ModuleContext, changed: (path: string) => boolean): string[] => uniq(files.flatMap((f) => wantsOf(f, ctx, changed(f.path))));
