import type { RulesLinker } from "../../engine/pack.ts";
import { PHP } from "./index.ts";
import { PHP_RESOLVER } from "./resolver.ts";
import { PHP_RULES } from "./rules.ts";
import { phpWants } from "./wants.ts";

// tree-sitter-php 0.24.2's `queries/tags.scm`, copied unchanged.
const UNITS = String.raw`(namespace_definition
  name: (namespace_name) @name) @definition.module

(interface_declaration
  name: (name) @name) @definition.interface

(trait_declaration
  name: (name) @name) @definition.interface

(class_declaration
  name: (name) @name) @definition.class

(class_interface_clause [(name) (qualified_name)] @name) @reference.implementation

(property_declaration
  (property_element (variable_name (name) @name))) @definition.field

(function_definition
  name: (name) @name) @definition.function

(method_declaration
  name: (name) @name) @definition.function

(object_creation_expression
  [
    (qualified_name (name) @name)
    (variable_name (name) @name)
  ]) @reference.class

(function_call_expression
  function: [
    (qualified_name (name) @name)
    (variable_name (name)) @name
  ]) @reference.call

(scoped_call_expression
  name: (name) @name) @reference.call

(member_call_expression
  name: (name) @name) @reference.call
`;

export const PHP_LINKER: RulesLinker = {
    kind: "rules",
    packs: [PHP],
    units: UNITS,
    rules: PHP_RULES,
    resolver: PHP_RESOLVER,
    isImport: (t, n) => t.type[n] === "namespace_use_declaration",
    configFiles: () => [["composer.json"]],
    wants: phpWants,
};
