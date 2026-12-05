/** Node shapes of tree-sitter-rust 0.24.0. */

import { ancestorOfType, type Flat } from "../../engine/syntax.ts";

export const CLASSES: ReadonlySet<string> = new Set(["impl_item", "trait_item", "struct_item", "enum_item", "union_item"]);

export const selfClass = (t: Flat, n: number): number => ancestorOfType(t, n, CLASSES);
