import { wordSet } from "../../core/text.ts";

/**
 * How a form reads the forms after its head: `call`, all code; `skip`, none of them code; `macro`, a macro whose
 * meaning the tables don't hold; `unknown`, a head of no known meaning; the rest, the special form or macro of that
 * name. A name no table gives a form is a function's.
 */
export type Shape = "call" | "skip" | "macro" | "unknown" | "var" | "def" | "defmulti" | "defn" | "fn" | "defmethod" | "let" | "if-let" | "letfn" | "binding" | "for" | "case" | "try" | "as->" | "deftype" | "extend" | "proxy" | "thread" | "steps" | "this-as" | "are" | "comment";

export const byName = <V>(groups: readonly (readonly [V, string])[]): ReadonlyMap<string, V> => new Map(groups.flatMap(([value, names]) => names.split(" ").map((name) => [name, value] as const)));

/** The compiler reads a special form before any local or var of its name. `.` and `letfn*` read their forms in ways the walk doesn't follow. */
export const SPECIAL = byName<Shape>([
    ["def", "def"],
    ["let", "let* loop*"],
    ["fn", "fn*"],
    ["unknown", "letfn* ."],
    ["skip", "quote case* import* deftype* reify* js* & ns* defrecord*"],
    ["var", "var"],
    ["try", "try"],
    ["call", "if do recur throw monitor-enter monitor-exit set! catch finally new"],
]);

/** clojure.core's and cljs.core's macros whose forms aren't a call's; any other core name reads as a call. */
export const CORE_MACROS = byName<Shape>([
    ["def", "defonce defstruct goog-define"],
    ["defmulti", "defmulti"],
    ["defn", "defn defn- defmacro definline"],
    ["defmethod", "defmethod"],
    ["fn", "fn bound-fn"],
    ["let", "let loop with-open with-local-vars dotimes when-let when-some when-first"],
    ["if-let", "if-let if-some"],
    ["letfn", "letfn"],
    ["binding", "binding with-redefs"],
    ["for", "for doseq"],
    ["case", "case"],
    ["as->", "as->"],
    ["deftype", "deftype defrecord"],
    ["extend", "reify extend-type extend-protocol specify specify!"],
    ["proxy", "proxy"],
    ["thread", "-> ->>"],
    ["steps", "some-> some->> cond-> cond->> doto"],
    ["this-as", "this-as"],
    ["comment", "comment"],
    ["skip", "ns import refer-clojure declare defprotocol definterface gen-class gen-interface memfn"],
    ["unknown", "with-precision proxy-super simple-benchmark amap areduce .."],
]);

const FUNCTIONS_ONLY: ReadonlyMap<string, Shape> = new Map();

/** clojure.test's call-shaped macros are listed too: a name referred whole from it is its own. */
const TEST = byName<Shape>([
    ["def", "deftest deftest-"],
    ["are", "are"],
    ["this-as", "async"],
    ["skip", "set-test"],
    ["call", "is testing with-test with-test-out try-expr run-tests run-all-tests test-var use-fixtures"],
]);

/** Namespaces outside the repository whose macros the tables know; their other vars are functions. */
export const LIBRARIES: ReadonlyMap<string, ReadonlyMap<string, Shape>> = new Map([
    ..."string set walk edn java.io data zip instant math datafy reflect java.shell tools.logging".split(" ").map((n) => [`clojure.${n}`, FUNCTIONS_ONLY] as const),
    ["clojure.test", TEST],
    ["cljs.test", TEST],
    ["clojure.spec.alpha", byName<Shape>([["def", "def fdef"], ["skip", "keys keys*"]])],
    ["clojure.core.async", byName<Shape>([["let", "go-loop"], ["unknown", "alt! alt!!"]])],
    ["clojure.pprint", byName<Shape>([["unknown", "pprint-logical-block print-length-loop"]])],
    ["clojure.repl", byName<Shape>([["skip", "doc source dir"]])],
]);

export const CORE_NS: ReadonlySet<string> = new Set(["clojure.core", "cljs.core"]);

/** Each def head, whatever its namespace: what it defines, and the shape it reads with. */
export const DEFINES: ReadonlyMap<string, readonly [string, Shape]> = new Map<string, readonly [string, Shape]>([
    ["defn", ["fn", "defn"]],
    ["defn-", ["fn", "defn"]],
    ["definline", ["fn", "defn"]],
    ["defmacro", ["macro", "defn"]],
    ["defmulti", ["multi", "defmulti"]],
    ["def", ["value", "def"]],
    ["defonce", ["value", "def"]],
    ["defprotocol", ["protocol", "skip"]],
    ["defrecord", ["record", "deftype"]],
    ["deftype", ["type", "deftype"]],
    ["definterface", ["interface", "skip"]],
    ["deftest", ["test", "def"]],
    ["defmethod", ["method", "defmethod"]],
]);

/** The forms whose bodies run when a file loads: a def inside one at the top level is the namespace's own. */
export const LOAD_TIME: ReadonlySet<string> = wordSet("let let* letfn when when-not when-let when-some if if-not if-let if-some do binding with-redefs locking");
