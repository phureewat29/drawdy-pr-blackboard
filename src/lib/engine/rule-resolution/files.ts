import type { RulesBinding, RulesFile, RulesImport, RulesScope } from "../rule-table.ts";
import type { Typing } from "../rule-resolution.ts";
import type { Unit } from "../pack.ts";
import { getOrThrow, groupToMap } from "../../core/maps.ts";
import { CLASSY } from "./model.ts";

export type Files = ReturnType<typeof indexFiles>;

const bindsValue = (b: RulesBinding): b is RulesBinding & { unit: Unit } => b.unit?.kind === "value";

const valueBindings = (f: RulesFile) =>
    f.scopes
        .flatMap((s) => [...s.names.values()])
        .flat()
        .filter(bindsValue)
        .map((b) => [b.unit.id, { f, b }] as const);

const starImports = (f: RulesFile) =>
    f.imports.flatMap((i) => {
        const scope = f.importScope.get(i);
        return i.name === "*" && scope ? [{ scope, i }] : [];
    });

/** In units sorted by start, the last to start at or before `offset`; -1 for none. It recurses log2 of the units deep. */
const lastStartingBy = (us: readonly Unit[], offset: number, lo: number, hi: number): number => {
    if (lo > hi) return hi;
    const mid = (lo + hi) >> 1;
    return us[mid].start <= offset ? lastStartingBy(us, offset, mid + 1, hi) : lastStartingBy(us, offset, lo, mid - 1);
};

export const indexFiles = (files: readonly RulesFile[], typing: Typing) => {
    const pkgOf = new Map(files.map((f) => [f, typing.packages?.keyOf(f.path, f.flat) ?? null]));
    const byPackage = groupToMap(
        files.filter((f) => pkgOf.get(f)),
        (f) => getOrThrow(pkgOf, f)
    );
    const fileOfUnit = new Map(files.flatMap((f) => f.units.map((u) => [u.id, f] as const)));
    const unitById = new Map(files.flatMap((f) => f.units.map((u) => [u.id, u] as const)));
    const bindingOfUnit: ReadonlyMap<string, { f: RulesFile; b: RulesBinding }> = new Map(files.flatMap(valueBindings));
    const stars = new Map([...groupToMap(files.flatMap(starImports), (x) => x.scope)].map(([scope, xs]) => [scope, xs.map((x) => x.i)]));

    const fileOf = (u: Unit): RulesFile => getOrThrow(fileOfUnit, u.id);
    const parentOf = (u: Unit): Unit | undefined => (u.parent ? unitById.get(u.parent) : undefined);
    /** A unit and each one around it, innermost first. */
    const unitsOut = (u: Unit | undefined): Unit[] => (u ? [u, ...unitsOut(parentOf(u))] : []);
    const starsIn = (s: RulesScope): RulesImport[] => stars.get(s) ?? [];
    const packageOf = (f: RulesFile): string | null => pkgOf.get(f) ?? null;

    // Once per site. Units nest, so the one holding an offset is the last to start at or before it, or one around that.
    const unitAt = (f: RulesFile, offset: number): Unit | undefined => {
        const at = lastStartingBy(f.units, offset, 0, f.units.length - 1);
        return at < 0 ? undefined : unitsOut(f.units[at]).find((u) => offset < u.end);
    };

    const classAround = (f: RulesFile, offset: number): Unit | undefined => unitsOut(unitAt(f, offset)).find((u) => CLASSY.has(u.kind));

    /** By the language's rule where it has one, so that a class inside a function, which is no unit, means none. */
    const selfUnit = (f: RulesFile, n: number): Unit | undefined => {
        const rule = typing.selfClass;
        if (!rule) return classAround(f, f.flat.start[n]);
        const node = rule(f.flat, n);
        const u = node >= 0 ? f.unitByNode.get(node) : undefined;
        return u && CLASSY.has(u.kind) ? u : undefined;
    };

    const keyOfTypeUnit = (u: Unit): string => {
        const f = fileOf(u);
        const pk = packageOf(f);
        return pk ? `${pk}#${u.name}` : u.id;
    };

    return { files, typing, byPackage, bindingOfUnit, fileOf, unitsOut, starsIn, packageOf, unitAt, selfUnit, keyOfTypeUnit };
};
