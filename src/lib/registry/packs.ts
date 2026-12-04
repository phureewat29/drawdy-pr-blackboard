/**
 * The order is the order the reader is told parsers in ("Python and Go parsers") and the order test-case rules are
 * tried. This list goes to the driver too, so it holds no parser code.
 */

import { C } from "../langs/c/index.ts";
import { CLOJURE } from "../langs/clojure/index.ts";
import { CPP } from "../langs/cpp/index.ts";
import { CSHARP } from "../langs/csharp/index.ts";
import { ELIXIR } from "../langs/elixir/index.ts";
import { FORMATS } from "../langs/formats/index.ts";
import { GO } from "../langs/go/index.ts";
import { HASKELL } from "../langs/haskell/index.ts";
import { JAVA } from "../langs/java/index.ts";
import { JAVASCRIPT, TYPESCRIPT } from "../langs/javascript/index.ts";
import { KOTLIN } from "../langs/kotlin/index.ts";
import type { LanguagePack } from "../engine/pack.ts";
import { PHP } from "../langs/php/index.ts";
import { PYTHON } from "../langs/python/index.ts";
import { RUBY } from "../langs/ruby/index.ts";
import { RUST } from "../langs/rust/index.ts";
import { SCALA } from "../langs/scala/index.ts";
import { SWIFT } from "../langs/swift/index.ts";

export const PACKS: readonly LanguagePack[] = [TYPESCRIPT, JAVASCRIPT, PYTHON, GO, RUST, JAVA, CLOJURE, ELIXIR, KOTLIN, SWIFT, RUBY, PHP, CSHARP, C, CPP, SCALA, HASKELL, ...FORMATS];
