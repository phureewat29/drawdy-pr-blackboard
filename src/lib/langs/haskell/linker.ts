/** Units only: open imports need the other modules' exports, and class methods dispatch, so no lines. */

import type { FoundUnit } from "../../engine/rule-table.ts";
import { child, children, namedChildren, nextSibling, textOf, type Flat } from "../../engine/syntax.ts";
import { docAbove } from "../../engine/text-layout.ts";
import { unitsOnly } from "../../engine/units-only.ts";
import { HASKELL } from "./index.ts";

// tree-sitter-haskell 0.23.1 ships no `tags.scm`; `type_synomym` is its spelling.
const UNITS = String.raw`(declarations (signature name: (_) @name) @definition.function)
(declarations (function name: (_) @name) @definition.function)
(declarations (function (infix operator: (_) @name)) @definition.function)
(declarations (bind name: (_) @name) @definition.function)
(declarations (data_type name: (_) @name) @definition.type)
(declarations (newtype name: (_) @name) @definition.type)
(declarations (type_synomym name: (_) @name) @definition.type)
(declarations (class name: (_) @name) @definition.class)
(declarations (instance name: (_) @name) @definition.class)
`;

// A Haddock comment is the doc of the declaration below it though the tree holds it apart, the first one inside the imports.
const doc = docAbove(new Set(["comment", "haddock"]));
const EQUATIONS: ReadonlySet<string> = new Set(["function", "bind"]);
const KINDS: ReadonlyMap<string, FoundUnit["kind"]> = new Map([["signature", "function"], ["function", "function"], ["bind", "function"], ["data_type", "type"], ["newtype", "type"], ["type_synomym", "type"], ["class", "class"], ["instance", "class"]]);
const KEYWORDS: ReadonlyMap<string, string> = new Map([["data_type", "data"], ["newtype", "newtype"], ["type_synomym", "type"], ["class", "class"], ["instance", "instance"]]);

/** An operator by itself: `<+>` from `(<+>)` or `` `plus` ``. */
const bareName = (t: Flat, n: number): number => (n >= 0 && (t.type[n] === "prefix_id" || t.type[n] === "infix_id") ? bareName(t, namedChildren(t, n)[0] ?? -1) : n);

/** An equation written infix (`a <+> b`, `` a `plus` b ``) defines its operator. */
const infixOperator = (t: Flat, n: number): number =>
    children(t, n)
        .filter((c) => t.type[c] === "infix")
        .map((c) => child(t, c, "operator"))
        .find((op) => op >= 0) ?? -1;

const nameOf = (t: Flat, n: number): number => {
    const named = child(t, n, "name");
    if (named >= 0) return bareName(t, named);
    return t.type[n] === "function" ? bareName(t, infixOperator(t, n)) : -1;
};

const unit = (t: Flat, _capture: string, node: number): FoundUnit | null => {
    const kind = KINDS.get(t.type[node]);
    const name = nameOf(t, node);
    return kind && name >= 0 ? { kind, nameNode: name, outer: node, doc: doc(t, t.start[node]) } : null;
};

const cardName = (t: Flat, u: { node: number; name: string }): string => {
    const ty = t.type[u.node];
    if (ty === "instance") {
        const patterns = child(t, u.node, "patterns");
        return `instance ${u.name}${patterns >= 0 ? ` ${textOf(t, patterns).replace(/\s+/g, " ")}` : ""}`;
    }
    const keyword = KEYWORDS.get(ty);
    if (keyword !== undefined) return `${keyword} ${u.name}`;
    return /^[a-z_]/i.test(u.name) ? u.name : `(${u.name})`;
};

const NON_DECLARATIONS: ReadonlySet<string> = new Set(["comment", "haddock", "pragma", "cpp"]);

const noDeclarationUntil = (t: Flat, previous: number, node: number): boolean => {
    const x = nextSibling(t, previous, (s) => NON_DECLARATIONS.has(t.type[s]));
    return x < 0 || x === node;
};

/** Each equation is a declaration of its own: one joins the signature or equation right before it. */
const continues = (t: Flat, previous: number, node: number): boolean => EQUATIONS.has(t.type[node]) && (EQUATIONS.has(t.type[previous]) || t.type[previous] === "signature") && noDeclarationUntil(t, previous, node);

export const HASKELL_LINKER = unitsOnly(
    [HASKELL],
    UNITS,
    { unit, continues, cardName },
    (t, n) => t.type[n] === "imports"
);
