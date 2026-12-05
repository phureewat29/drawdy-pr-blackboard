/**
 * Units alone: overloads by type, templates, argument-dependent lookup and macros decide C++'s calls, so it draws no
 * lines yet. The calls a board could prove were 10 % of bitcoin's, before reads and macros blocked some.
 */

import { C_LINKING } from "../c/family.ts";
import type { Flat } from "../../engine/syntax.ts";
import type { RulesLinker } from "../../engine/pack.ts";
import { unitsWithResolver } from "../../engine/units-only.ts";
import { CPP } from "./index.ts";

/** tree-sitter-cpp 0.23.4's `queries/tags.scm`, copied unchanged. */
const UNITS = String.raw`(struct_specifier name: (type_identifier) @name body:(_)) @definition.class

(declaration type: (union_specifier name: (type_identifier) @name)) @definition.class

(function_declarator declarator: (identifier) @name) @definition.function

(function_declarator declarator: (field_identifier) @name) @definition.function

(function_declarator declarator: (qualified_identifier scope: (namespace_identifier) @local.scope name: (identifier) @name)) @definition.method

(type_definition declarator: (type_identifier) @name) @definition.type

(enum_specifier name: (type_identifier) @name) @definition.type

(class_specifier name: (type_identifier) @name) @definition.class
`;

const isImport = (t: Flat, n: number) => t.type[n] === "preproc_include" || t.type[n] === "using_declaration";

/** Headers are C++'s, and C's calls read what they declare and define: hence C's resolver and reads. */
export const CPP_LINKER: RulesLinker = unitsWithResolver([CPP], UNITS, C_LINKING.units, { resolver: C_LINKING.resolver, wants: C_LINKING.wants }, isImport);
