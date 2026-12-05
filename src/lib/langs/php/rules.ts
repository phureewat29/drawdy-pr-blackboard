import type { Role, RulesImport, RuleTable, FoundUnit } from "../../engine/rule-table.ts";
import { ancestorOfType, child, namedChildren, nodesWhere, textOf, type Flat } from "../../engine/syntax.ts";
import { perTree } from "../../core/memo.ts";
import { CLASS_KINDS, FUNCTIONS, isInstanceof, nameText } from "./nodes.ts";

const NESTING: ReadonlySet<string> = new Set([...FUNCTIONS, "anonymous_class"]);

const nested = (t: Flat, n: number): boolean => ancestorOfType(t, n, NESTING) >= 0;

// Not tags.scm's namespaces or properties.
const UNIT_KINDS: ReadonlyMap<string, FoundUnit["kind"]> = new Map([["definition.function", "function"], ["definition.class", "class"], ["definition.interface", "class"]]);

// Only declarations a file or a namespace holds are cards: what a function, a closure or an anonymous class holds belongs to the code around it.
const unit: RuleTable["unit"] = (t, capture, node) => {
    const kind = UNIT_KINDS.get(capture);
    return kind && !nested(t, node) ? { kind, nameNode: child(t, node, "name"), outer: node } : null;
};

export const CALLS: ReadonlySet<string> = new Set(["member_call_expression", "nullsafe_member_call_expression", "scoped_call_expression"]);

const SKIP: Role = { kind: "skip" };

const BARE_IN = new Map<string, (t: Flat, e: number, parent: number) => boolean>([
    ["function_call_expression", (t, e) => t.field[e] === "function"],
    ["scoped_call_expression", (t, e) => t.field[e] === "scope"],
    ["scoped_property_access_expression", (t, e) => t.field[e] === "scope"],
    ["class_constant_access_expression", (t, e, p) => namedChildren(t, p)[0] === e],
    ["binary_expression", (t, e, p) => t.field[e] === "right" && isInstanceof(t, p)],
    ...["named_type", "base_clause", "class_interface_clause", "use_declaration", "attribute", "object_creation_expression"].map((type) => [type, () => true] as const),
]);

/** The node a name stands for: a qualified name's last segment stands for the whole name. */
export const siteNode = (t: Flat, n: number): number => (t.type[t.parent[n]] === "qualified_name" ? t.parent[n] : n);

const role = (t: Flat, n: number): Role => {
    const e = siteNode(t, n);
    const p = t.parent[e];
    const ty = t.type[p];
    if (CALLS.has(ty) && t.field[e] === "name") return { kind: "member", receiver: child(t, p, ty === "scoped_call_expression" ? "scope" : "object"), expr: e };
    return BARE_IN.get(ty)?.(t, e, p) ? { kind: "bare", expr: e } : SKIP;
};

type UseClause = RulesImport & { name: string };

/** Every `use` clause, grouped or not: classes', functions' (`use function`) and constants' (`use const`). */
export const useClauses = perTree((t: Flat): UseClause[] =>
    nodesWhere(t, (n) => t.type[n] === "namespace_use_declaration").flatMap((n) => {
        const prefix = nameText(t, namedChildren(t, n).find((c) => t.type[c] === "namespace_name") ?? -1);
        const group = child(t, n, "body");
        return namedChildren(t, group >= 0 ? group : n).flatMap((c): UseClause[] => {
            const path = namedChildren(t, c).find((x) => t.field[x] !== "alias" && (t.type[x] === "name" || t.type[x] === "qualified_name"));
            if (t.type[c] !== "namespace_use_clause" || path === undefined) return [];
            const full = [prefix, nameText(t, path)].filter(Boolean).join("\\").replace(/^\\/, "");
            const cut = full.lastIndexOf("\\");
            const name = full.slice(cut + 1);
            const alias = child(t, c, "alias");
            const last = namedChildren(t, path).findLast((x) => t.type[x] === "name") ?? path;
            return [{ local: alias >= 0 ? textOf(t, alias) : name, spec: full.slice(0, Math.max(cut, 0)), level: 0, name, node: last, bind: alias >= 0 ? alias : last, stmt: n }];
        });
    })
);

/** The enums tags.scm leaves out. */
const extraUnits: RuleTable["extraUnits"] = (t) => nodesWhere(t, (n) => t.type[n] === "enum_declaration" && !nested(t, n)).map((n) => ({ kind: "class" as const, nameNode: child(t, n, "name"), outer: n, node: n }));

const cardName: RuleTable["cardName"] = (t, u, parent) => {
    const kind = CLASS_KINDS.get(t.type[u.node]);
    if (kind) return `${kind} ${u.name}`;
    return parent ? `${parent.name}::${u.name}()` : `${u.name}()`;
};

// A first-class callable (`$x->m(...)`) is a value; `new Foo(…)` calls the constructor, and the resolver names its class too.
const isCallee: RuleTable["isCallee"] = (t, e) => {
    const p = t.parent[e];
    return t.type[namedChildren(t, child(t, p, "arguments"))[0]] !== "variadic_placeholder" && ((CALLS.has(t.type[p]) && t.field[e] === "name") || t.field[e] === "function" || t.type[p] === "object_creation_expression");
};

const isType: RuleTable["isType"] = (t, n) => !/^(name|function)$/.test(t.field[siteNode(t, n)]);

// No names are bound here: PHP's variables belong to their function, and the resolver reads them there.
export const PHP_RULES: RuleTable = { unit, extraUnits, cardName, scope: () => null, binds: () => undefined, identifiers: new Set(["name"]), role, isCallee, isType, imports: useClauses };
