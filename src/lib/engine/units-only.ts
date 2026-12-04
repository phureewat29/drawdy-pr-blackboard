/**
 * For a language whose names can't be proven yet: units get cards, and no name resolves from or into them. A
 * declaration inside an ERROR node, or right before one, is no unit: the parser recovered around it, so its extent
 * isn't known.
 */

import type { RuleTable } from "./rule-table.ts";
import { inError, isComment, nextSibling, type Flat } from "./syntax.ts";
import type { LanguagePack, Resolver, RulesLinker } from "./pack.ts";

type UnitRules = Pick<RuleTable, "unit" | "extraUnits" | "continues" | "cardName">;

/** Its own object, so its files are read apart from every other rule table's. */
const NO_NAMES: Resolver = { program: () => () => [] };

const errorAfter = (t: Flat, n: number): boolean => {
    const x = nextSibling(t, n, (s) => isComment(t, s));
    return x >= 0 && t.type[x] === "ERROR";
};

const sure = <R extends { outer: number }>(t: Flat, node: number, r: R | null): r is R => r !== null && !inError(t, node) && !errorAfter(t, r.outer);

type CallRules = Pick<RuleTable, "identifiers" | "role" | "isCallee">;

const NO_CALLS: CallRules = { identifiers: new Set(), role: () => ({ kind: "skip" }), isCallee: () => false };

/**
 * A language's units, and where `calls` is given its calls, which `resolver` names. Without calls a file names nothing,
 * so the read tier leaves its test files unread (`local`).
 */
export const unitsWithResolver = (
    packs: readonly LanguagePack[],
    units: string,
    { extraUnits, ...rules }: UnitRules,
    { resolver, wants, calls }: { resolver: Resolver; wants?: RulesLinker["wants"]; calls?: CallRules },
    isImport?: (t: Flat, n: number) => boolean
): RulesLinker => ({
    kind: "rules",
    packs,
    units,
    rules: {
        unit: (t, capture, node) => {
            if (inError(t, node)) return null;
            const r = rules.unit(t, capture, node);
            return sure(t, node, r) ? r : null;
        },
        ...(extraUnits ? { extraUnits: (t: Flat) => extraUnits(t).filter((r) => sure(t, r.node, r)) } : {}),
        ...(rules.continues ? { continues: rules.continues } : {}),
        cardName: rules.cardName,
        scope: () => null,
        binds: () => undefined,
        ...(calls ?? NO_CALLS),
        isType: () => false,
        imports: () => [],
    },
    resolver,
    ...(wants ? { wants } : {}),
    ...(isImport ? { isImport } : {}),
    ...(calls ? {} : { local: true }),
});

export const unitsOnly = (packs: readonly LanguagePack[], units: string, rules: UnitRules, isImport?: (t: Flat, n: number) => boolean): RulesLinker =>
    unitsWithResolver(packs, units, rules, { resolver: NO_NAMES }, isImport);
