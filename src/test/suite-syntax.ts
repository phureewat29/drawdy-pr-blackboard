/** The shared parser for a suite, apart from suite.ts, so a suite that takes only a gate or a fake doesn't load tree-sitter. */

import type { Syntax } from "../lib/engine/syntax.ts";
import { testSyntax } from "./parser.ts";
import { loaded } from "./suite.ts";

/** tree-sitter with every grammar, for a suite: loaded in its `beforeAll`. */
export const suiteSyntax = (): (() => Syntax) => loaded(testSyntax);
