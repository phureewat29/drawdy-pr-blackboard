import type { Role, RuleTable } from "../../engine/rule-table.ts";
import { cardNameOf } from "../../engine/naming.ts";
import { child, textOf, type Flat } from "../../engine/syntax.ts";
import type { RulesLinker, UnitKind } from "../../engine/pack.ts";
import { byName, LOAD_TIME } from "./core.ts";
import { nameNode, pairsOf, plainName, symOf, valuesOf } from "./forms.ts";
import { CLOJURE } from "./index.ts";
import { CLOJURE_RESOLVER } from "./resolver.ts";
import { clojureWants } from "./wants.ts";

/** The grammar ships no `tags.scm`. The parser keeps only the definition captures, so the predicates on `@head` never run: the rule table checks the head itself. */
const UNITS = String.raw`; A top-level form whose head is a defining macro: (defn name ...), (def ^:private name ...), (defmethod name dispatch ...)
(source
  (list_lit
    .
    value: (sym_lit name: (sym_name) @head)
    .
    value: (sym_lit name: (sym_name) @name)
    (#any-of? @head "defn" "defn-" "defmacro" "defmulti" "defmethod" "def" "defonce" "defprotocol" "defrecord" "deftype" "definterface" "deftest")) @definition.function)

(source
  (list_lit
    .
    value: (sym_lit name: (sym_name) @head)
    .
    value: (sym_lit name: (sym_name) @name)
    (#eq? @head "ns")) @definition.module)
`;

/** `ns` makes no card: its form is the file's imports. */
const KINDS = byName<UnitKind>([
    ["function", "defn defn- defmacro defmulti defmethod deftest"],
    ["value", "def defonce"],
    ["type", "defprotocol defrecord deftype definterface"],
]);
const WORDS: ReadonlyMap<string, string> = new Map([
    ["defprotocol", "protocol"],
    ["defrecord", "record"],
    ["deftype", "type"],
    ["definterface", "interface"],
]);

const defParts = (t: Flat, n: number) => {
    const vs = t.type[n] === "list_lit" ? valuesOf(t, n) : [];
    const head = symOf(t, vs[0] ?? -1)?.name ?? "";
    const kind = KINDS.get(head);
    return kind !== undefined && plainName(t, vs[1]) !== null ? { head, kind, name: vs[1], vs } : null;
};

/** The def forms the units query can't reach: in a reader conditional's branch (`#?(:clj (defn …))`), or inside a form that runs at load time (`(let […] (defn …))`), any number deep. */
const nestedUnits = (t: Flat) => {
    const visit = (n: number, top: boolean): { kind: UnitKind; nameNode: number; outer: number; node: number }[] => {
        const type = t.type[n];
        if (type === "read_cond_lit" || type === "splicing_read_cond_lit") return pairsOf(valuesOf(t, n)).flatMap(([, x]) => (type === "read_cond_lit" ? [x] : valuesOf(t, x)).flatMap((y) => visit(y, false)));
        const d = defParts(t, n);
        if (d) return top ? [] : [{ kind: d.kind, nameNode: nameNode(t, d.name), outer: n, node: n }];
        return type === "list_lit" && LOAD_TIME.has(plainName(t, valuesOf(t, n)[0]) ?? "") ? valuesOf(t, n).slice(1).flatMap((x) => visit(x, false)) : [];
    };
    return valuesOf(t, 0).flatMap((x) => visit(x, true));
};

/** A multimethod's method goes by its dispatch value when that is short (`area :circle`). */
const cardName = (t: Flat, u: { node: number; name: string; kind: UnitKind }) => {
    const d = defParts(t, u.node);
    const word = d && WORDS.get(d.head);
    if (word) return `${word} ${u.name}`;
    const dispatch = d?.head === "defmethod" && d.vs[2] !== undefined ? textOf(t, d.vs[2]) : "";
    return dispatch && dispatch.length <= 24 && !dispatch.includes("\n") ? `${u.name} ${dispatch}` : cardNameOf({ name: u.name, kind: u.kind }, CLOJURE.naming);
};

/** A name `a/f` is written through `a`. */
const role = (t: Flat, n: number): Role => {
    const sym = t.parent[n];
    const ns = child(t, sym, "namespace");
    return ns >= 0 ? { kind: "path", receiver: ns, expr: sym } : { kind: "bare", expr: sym };
};

const isCallee = (t: Flat, expr: number) => (t.type[t.parent[expr]] === "list_lit" || t.type[t.parent[expr]] === "anon_fn_lit") && valuesOf(t, t.parent[expr])[0] === expr;

const RULES: RuleTable = {
    unit: (t, _capture, node) => {
        const d = t.parent[node] === 0 ? defParts(t, node) : null;
        return d && { kind: d.kind, nameNode: nameNode(t, d.name), outer: node };
    },
    extraUnits: nestedUnits,
    cardName,
    scope: () => null,
    binds: () => undefined,
    identifiers: new Set(["sym_name"]),
    role,
    isCallee,
    isType: () => false,
    imports: () => [],
};

const IMPORTS: ReadonlySet<string> = new Set(["ns", "require", "use", "import", "refer", "refer-clojure"]);

/** The grammar takes a raw NUL in a string for the file's end; a space keeps every offset. */
const prepare = (_grammar: string, text: string) => (text.includes("\0") ? text.replace(/\0/g, " ") : text);

export const CLOJURE_LINKER: RulesLinker = {
    kind: "rules",
    packs: [CLOJURE],
    prepare,
    units: UNITS,
    rules: RULES,
    resolver: CLOJURE_RESOLVER,
    isImport: (t, n) => t.type[n] === "list_lit" && IMPORTS.has(plainName(t, valuesOf(t, n)[0]) ?? ""),
    wants: clojureWants,
};
