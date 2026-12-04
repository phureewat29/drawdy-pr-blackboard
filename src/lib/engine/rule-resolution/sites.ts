import { scopeAround, type RulesFile, type RulesSite } from "../rule-table.ts";
import { memoize } from "../../../vendor/es-toolkit.ts";
import type { Unit } from "../pack.ts";
import type { Files } from "./files.ts";
import { CLASSY, NONE, type Val } from "./model.ts";
import type { Values } from "./values.ts";

export const createSites = ({ files, typing, fileOf, unitsOut, unitAt, keyOfTypeUnit }: Files, { nameVal, memberVal, exprVal, importVal, typeKey }: Values) => {
    // A site resolves only to a unit of its own name, or through an import's local name: no other site can make a link.
    const names = new Set(files.flatMap((f) => [...f.units.map((u) => u.name), ...f.imports.flatMap((i) => (i.local ? [i.local] : []))]));

    const siteUnit = (f: RulesFile, s: RulesSite): Unit | null => {
        if (!names.has(s.name)) return null;
        const v = siteVal(f, s);
        return v.kind === "unit" ? v.unit : null;
    };

    const siteVal = (f: RulesFile, s: RulesSite): Val => {
        if (s.ref === "import") return importSiteVal(f, s);
        return s.shape === "bare" ? nameVal(f, s.scope, s.name, s.node, s.start, 0) : memberVal(exprVal(f, s.receiver, s.scope, 0), s.name, 0);
    };

    const importsByNode = memoize((f: RulesFile) => new Map(f.imports.map((i) => [i.node, i])));

    const importSiteVal = (f: RulesFile, s: RulesSite): Val => {
        const imp = importsByNode(f).get(s.node);
        return imp ? importVal(f, imp, 0) : NONE("import");
    };

    const ownerKeyOf = memoize((u: Unit): string | null => {
        const f = fileOf(u);
        const ownerType = typing.ownerType;
        return ownerType ? typeKey(f, ownerType(f.flat, u.node), scopeAround(f, u.node), 0) : null;
    });

    /** Whether `target` is the type the code at `offset` belongs to without nesting (a Go receiver, a Rust impl's type): no string runs from a method to its own type. */
    const ownType = (f: RulesFile, offset: number, target: Unit): boolean => {
        const ownerType = typing.ownerType;
        if (!ownerType || !CLASSY.has(target.kind)) return false;
        const owned = unitsOut(unitAt(f, offset)).find((u) => ownerType(f.flat, u.node) >= 0);
        return owned !== undefined && ownerKeyOf(owned) === keyOfTypeUnit(target);
    };

    return { siteUnit, ownType, fileOf };
};
