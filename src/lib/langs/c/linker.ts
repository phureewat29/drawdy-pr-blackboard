import type { Role, RuleTable } from "../../engine/rule-table.ts";
import type { Flat } from "../../engine/syntax.ts";
import type { RulesLinker } from "../../engine/pack.ts";
import { unitsWithResolver } from "../../engine/units-only.ts";
import { C } from "./index.ts";
import { C_LINKING } from "./family.ts";

/** tree-sitter-c 0.24.1's `queries/tags.scm`, copied unchanged. */
const UNITS = String.raw`(struct_specifier name: (type_identifier) @name body:(_)) @definition.class

(declaration type: (union_specifier name: (type_identifier) @name)) @definition.class

(function_declarator declarator: (identifier) @name) @definition.function

(type_definition declarator: (type_identifier) @name) @definition.type

(enum_specifier name: (type_identifier) @name) @definition.type
`;

const isImport = (t: Flat, n: number) => t.type[n] === "preproc_include";

const isCallee = (t: Flat, n: number) => t.field[n] === "function" && t.type[t.parent[n]] === "call_expression";

const SKIP: Role = { kind: "skip" };

const CALLS: Pick<RuleTable, "identifiers" | "role" | "isCallee"> = {
    identifiers: new Set(["identifier"]),
    role: (t, n) => (isCallee(t, n) ? { kind: "bare", expr: n } : SKIP),
    isCallee,
};

export const C_LINKER: RulesLinker = unitsWithResolver([C], UNITS, C_LINKING.units, { resolver: C_LINKING.resolver, wants: C_LINKING.wants, calls: CALLS }, isImport);
