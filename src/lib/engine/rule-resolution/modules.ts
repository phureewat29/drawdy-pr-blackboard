import type { RulesFile } from "../rule-table.ts";
import { uniq } from "../../../vendor/es-toolkit.ts";
import type { ModuleContext, ModuleFiles } from "../pack.ts";
import { getOrMake } from "../../core/maps.ts";
import type { Files } from "./files.ts";
import { NONE, type Val } from "./model.ts";

export type Modules = ReturnType<typeof createModules>;

export const createModules = ({ files, typing: { packages }, byPackage, packageOf }: Files, moduleFiles: ModuleFiles, ctx: ModuleContext) => {
    const byPath = new Map(files.map((f) => [f.path, f]));
    // One context for every lookup, knowing this language's files alone: what a lookup learns from the paths known holds for all of them.
    const lookupContext: ModuleContext = { ...ctx, known: [...byPath.keys()] };
    const modules = new Map<string, RulesFile[]>();

    const moduleOf = (from: RulesFile, spec: string, level: number): RulesFile[] =>
        getOrMake(modules, `${from.path}\n${spec}\n${level}`, () => uniq(moduleFiles(from.path, spec, level, lookupContext).flatMap((c) => byPath.get(c) ?? [])));

    const ownNamed = (mods: readonly RulesFile[], name: string) => mods.length > 0 && mods.every((g) => packages?.ownName(g.flat) === name);

    /** The one unnamed import whose module's files all give themselves `name`; null where none does. */
    const implicitImport = (f: RulesFile, name: string): Val | null => {
        if (!packages) return null;
        const specs = new Set(f.imports.filter((i) => i.implicit).map((i) => i.spec));
        const named = [...specs].map((spec) => moduleOf(f, spec, 0)).filter((mods) => ownNamed(mods, name));
        if (named.length > 1) return NONE("two imports named alike");
        return named.length === 1 ? { kind: "module", files: named[0], spec: name } : null;
    };

    /** Through the other files of its package it sees; null outside a package. */
    const packageLookup = (f: RulesFile, name: string): Val | null => {
        const pk = packageOf(f);
        if (!packages || !pk) return null;
        const seen = (byPackage.get(pk) ?? []).filter((g) => g !== f && packages.sees(f, g));
        const bindings = seen.flatMap((g) => (g.module.names.get(name) ?? []).filter((b) => b.kind !== "import"));
        const found = uniq(bindings.flatMap((b) => b.unit ?? []));
        if (found.length === 1 && bindings.every((b) => b.unit)) return { kind: "unit", unit: found[0] };
        return NONE(found.length > 1 ? "several in package" : "not in package files read");
    };

    return { moduleOf, ownNamed, implicitImport, packageLookup };
};
