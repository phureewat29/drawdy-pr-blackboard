import type { Hunk } from "./diff.ts";
import { PACKS } from "../registry/packs.ts";
import { expandTabs } from "../core/text.ts";
import { uniq } from "../../vendor/es-toolkit.ts";

// `indent` is in columns, so a card can nest cases under their group (`describe`).
export type TestCase = { name: string; at: number; t: "add" | "del"; group: boolean; indent: number };

// Every pack's rule, in pack order: a test file's own language isn't known to name its cases.
const CASE_RULES = uniq(PACKS.flatMap((p) => (p.cases ? [p.cases] : [])));

// A rule returns undefined to pass the line on, null for a line of its language that names no case.
const caseOf = (line: string, next: string | undefined): { name: string; group: boolean } | null => {
    // hot path: every changed line of every test file asks the rules; as firstResult, testCases ran 4.1% slower by best, 6.8% by median pair (35,168 lines, 21 pairs).
    for (const rule of CASE_RULES) {
        const c = rule(line, next);
        if (c !== undefined) return c;
    }
    return null;
};

export const testCases = (hunks: readonly Hunk[]): TestCase[] =>
    hunks.flatMap((h) =>
        h.lines.flatMap((l, i): TestCase[] => {
            if (l.t === "ctx") return [];
            const c = caseOf(l.text, h.lines[i + 1]?.text);
            return c ? [{ name: c.name, at: l.at, t: l.t, group: c.group, indent: expandTabs(l.text).search(/\S|$/) }] : [];
        })
    );
