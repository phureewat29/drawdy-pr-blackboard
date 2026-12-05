// A class's header (its type parameters, supertypes and annotations) sees the names around the class, not its members; a record's components are the one exception (JLS 6.3).

import { seenAt } from "../../engine/rule-resolution.ts";
import { scopeAt, scopesOut, type RulesBinding, type RulesScope } from "../../engine/rule-table.ts";
import { child } from "../../engine/syntax.ts";
import { firstResult } from "../../core/lists.ts";
import { isAnonymous, type JFile, type JType } from "./files.ts";

export const scopesUp = (jf: JFile, n: number): RulesScope[] => scopesOut(scopeAt(jf.f, n));

/** A try's resource is seen in its own try block, never its catch or finally (JLS 14.20.3). */
const resourceSeen = (jf: JFile, b: RulesBinding, at: number): boolean => {
    const t = jf.t;
    if (t.type[t.parent[b.node]] !== "resource") return true;
    const body = child(t, t.parent[t.parent[t.parent[b.node]]], "body");
    return body >= 0 && at < t.end[body];
};

const visible = (jf: JFile, bs: RulesBinding[] | undefined, at: number): RulesBinding[] => (seenAt(bs, at) ?? []).filter((b) => resourceSeen(jf, b, at));

export const variablesSeen = (jf: JFile, s: RulesScope, name: string, at: number): RulesBinding[] => visible(jf, s.names.get(name), at).filter((b) => b.kind === "local" || b.kind === "param");

export const typesSeen = (jf: JFile, s: RulesScope, name: string, at: number): RulesBinding[] => visible(jf, s.names.get(name), at).filter((b) => b.kind === "type");

export const isTypeParam = (jf: JFile, b: RulesBinding): boolean => jf.t.type[jf.t.parent[b.node]] === "type_parameter";

export const inBody = (T: JType, n: number): boolean => {
    if (isAnonymous(T)) return true;
    const t = T.file.t;
    const within = (x: number) => x >= 0 && t.start[x] <= t.start[n] && t.end[n] <= t.end[x];
    return within(child(t, T.node, "body")) || (T.kind === "record" && within(child(t, T.node, "parameters")));
};

export const classAround = (jf: JFile, n: number): JType | null => {
    const s = scopesUp(jf, n).find((x) => x.kind === "class");
    return s ? (jf.byNode.get(s.node) ?? null) : null;
};

export const typeParameterOf = (jf: JFile, n: number, name: string): number =>
    firstResult(scopesUp(jf, n), (s) => {
        const b = typesSeen(jf, s, name, jf.t.start[n]).at(-1);
        if (!b) return undefined;
        return isTypeParam(jf, b) ? jf.t.parent[b.node] : -1;
    }) ?? -1;
