/**
 * For the parser worker alone. A linker goes here once a truth gate finds no wrong link and an independent review
 * agrees. Own linkers link first, in this order, then every rule table in one pass.
 */

import { C_LINKER } from "../langs/c/linker.ts";
import { CLOJURE_LINKER } from "../langs/clojure/linker.ts";
import { CPP_LINKER } from "../langs/cpp/linker.ts";
import { CSHARP_LINKER } from "../langs/csharp/linker.ts";
import { ELIXIR_LINKER } from "../langs/elixir/linker.ts";
import { GO_LINKER } from "../langs/go/linker.ts";
import { HASKELL_LINKER } from "../langs/haskell/linker.ts";
import { JAVA_LINKER } from "../langs/java/linker.ts";
import { JS_LINKER } from "../langs/javascript/linker.ts";
import { KOTLIN_LINKER } from "../langs/kotlin/linker.ts";
import type { Linker } from "../engine/pack.ts";
import { PHP_LINKER } from "../langs/php/linker.ts";
import { PYTHON_LINKER } from "../langs/python/linker.ts";
import { RUST_LINKER } from "../langs/rust/linker.ts";
import { SCALA_LINKER } from "../langs/scala/linker.ts";

export const LINKERS: readonly Linker[] = [JS_LINKER, PYTHON_LINKER, GO_LINKER, RUST_LINKER, JAVA_LINKER, CSHARP_LINKER, PHP_LINKER, ELIXIR_LINKER, CLOJURE_LINKER, KOTLIN_LINKER, C_LINKER, CPP_LINKER, SCALA_LINKER, HASKELL_LINKER];
