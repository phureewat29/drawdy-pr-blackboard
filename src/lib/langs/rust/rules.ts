/** An inline `mod` sees its parent only through `use super::*`. */

import type { Emit, Role, RulesImport, RuleTable } from "../../engine/rule-table.ts";
import { child, closest, namedChildren, nodesWhere, prevSibling, textOf, type Flat } from "../../engine/syntax.ts";
import { perTree } from "../../core/memo.ts";
import { cardNameOf } from "../../engine/naming.ts";
import { RUST } from "./index.ts";
import { expressionMacro, loneReceiver, macroBound, opensCall } from "./macros.ts";
import { CLASSES } from "./nodes.ts";
import { lookup } from "../../core/maps.ts";

const NO_NAMES: ReadonlySet<string> = new Set(["scoped_identifier", "type_identifier", "scoped_type_identifier", "string_literal", "integer_literal"]);

const patternNames = (t: Flat, n: number): number[] => {
    if (n < 0) return [];
    const ty = t.type[n];
    if (ty === "identifier" || ty === "shorthand_field_identifier") return [n];
    if (NO_NAMES.has(ty)) return [];
    const named = (c: number) => !((ty === "tuple_struct_pattern" || ty === "struct_pattern") && t.field[c] === "type") && !(ty === "field_pattern" && t.field[c] === "name");
    return namedChildren(t, n)
        .filter(named)
        .flatMap((c) => patternNames(t, c));
};

const segments = (t: Flat, x: number): string[] => {
    if (x < 0) return [];
    return t.type[x] === "scoped_identifier" ? [...segments(t, child(t, x, "path")), textOf(t, child(t, x, "name"))] : [textOf(t, x)];
};

type UseEntries = (t: Flat, n: number, prefix: readonly string[], stmt: number) => RulesImport[];

const usePath: UseEntries = (t, n, prefix, stmt) => {
    const full = [...prefix, ...segments(t, n)];
    const last = t.type[n] === "scoped_identifier" ? child(t, n, "name") : n;
    return [{ local: full[full.length - 1], spec: full.slice(0, -1).join("::"), level: 0, name: full[full.length - 1], node: last, bind: last, stmt }];
};

const USE_ENTRIES = lookup<UseEntries>({
    scoped_use_list: (t, n, prefix, stmt) => {
        const base = [...prefix, ...segments(t, child(t, n, "path"))];
        return namedChildren(t, child(t, n, "list")).flatMap((c) => useEntries(t, c, base, stmt));
    },
    use_list: (t, n, prefix, stmt) => namedChildren(t, n).flatMap((c) => useEntries(t, c, prefix, stmt)),
    use_as_clause: (t, n, prefix, stmt) => {
        const full = [...prefix, ...segments(t, child(t, n, "path"))];
        const alias = child(t, n, "alias");
        return [{ local: textOf(t, alias), spec: full.slice(0, -1).join("::"), level: 0, name: full[full.length - 1], node: -1, bind: alias, stmt }];
    },
    use_wildcard: (t, n, prefix, stmt) => [{ local: "", spec: [...prefix, ...segments(t, namedChildren(t, n)[0] ?? -1)].join("::"), level: 0, name: "*", node: -1, bind: -1, stmt }],
    self: (_, n, prefix, stmt) => [{ local: prefix[prefix.length - 1] ?? "self", spec: prefix.slice(0, -1).join("::"), level: 0, name: prefix[prefix.length - 1] ?? null, node: -1, bind: n, stmt }],
    identifier: usePath,
    scoped_identifier: usePath,
    crate: usePath,
    super: usePath,
});

const useEntries: UseEntries = (t, n, prefix, stmt) => USE_ENTRIES(t.type[n])?.(t, n, prefix, stmt) ?? [];

const importsOf = (t: Flat): RulesImport[] => nodesWhere(t, (n) => t.type[n] === "use_declaration").flatMap((n) => useEntries(t, child(t, n, "argument"), [], n));

const imports = perTree(importsOf);

const DECLARATIONS = new Set([
    "function_item", "function_signature_item", "struct_item", "enum_item", "union_item", "type_item", "trait_item", "const_item", "static_item", "mod_item",
    "associated_type", "enum_variant", "macro_definition",
]);

/** An impl's or a trait's item: reached as `Self::f`, `T::f` or `x.f`, never by its name alone. */
const associated = (t: Flat, n: number) => {
    const list = t.parent[n];
    const owner = list >= 0 && t.type[list] === "declaration_list" ? t.parent[list] : -1;
    return owner >= 0 && (t.type[owner] === "impl_item" || t.type[owner] === "trait_item");
};

const binds = (t: Flat, n: number, emit: Emit) => {
    switch (t.type[n]) {
        case "function_item":
        case "function_signature_item":
            if (!associated(t, n)) emit(child(t, n, "name"), "def", { unitNode: n });
            return;
        case "parameter": {
            const pat = child(t, n, "pattern");
            const names = patternNames(t, pat);
            names.forEach((id) => emit(id, "param", names.length === 1 && id === pat ? { typeNode: child(t, n, "type") } : {}));
            return;
        }
        case "closure_parameters":
            namedChildren(t, n)
                .filter((c) => t.type[c] !== "parameter")
                .flatMap((c) => patternNames(t, c))
                .forEach((id) => emit(id, "param"));
            return;
        // A pattern's names are seen after it: before a `let`, and in its own value, the name means the one outside.
        case "let_declaration": {
            const pat = child(t, n, "pattern");
            const names = patternNames(t, pat);
            names.forEach((id) => emit(id, "local", names.length === 1 && id === pat ? { typeNode: child(t, n, "type"), init: child(t, n, "value"), from: t.end[n] } : { from: t.end[n] }));
            return;
        }
        case "let_condition":
            patternNames(t, child(t, n, "pattern")).forEach((id) => emit(id, "local", { from: t.end[n] }));
            return;
        case "for_expression": {
            const value = child(t, n, "value");
            patternNames(t, child(t, n, "pattern")).forEach((id) => emit(id, "local", value >= 0 ? { from: t.end[value] } : {}));
            return;
        }
        case "match_pattern":
            patternNames(t, n).forEach((id) => emit(id, "local", { from: t.end[n] }));
            return;
        case "struct_item":
        case "enum_item":
        case "union_item":
        case "type_item":
        case "trait_item":
            if (!associated(t, n)) emit(child(t, n, "name"), "type", { unitNode: n });
            return;
        case "const_item":
        case "static_item":
        case "mod_item":
            if (!associated(t, n)) emit(child(t, n, "name"), "local");
            return;
        case "type_parameter":
        case "constrained_type_parameter":
        case "optional_type_parameter":
        case "const_parameter": {
            const named = child(t, n, "name");
            const name = named >= 0 ? named : (namedChildren(t, n).find((c) => t.type[c] === "type_identifier" || t.type[c] === "identifier") ?? -1);
            if (name >= 0) emit(name, "param");
            return;
        }
        case "extern_crate_declaration": {
            const alias = child(t, n, "alias");
            emit(alias >= 0 ? alias : child(t, n, "name"), "local");
            return;
        }
    }
};

const USES_AND_ATTRIBUTES: ReadonlySet<string> = new Set(["use_declaration", "attribute_item", "inner_attribute_item"]);

/** Picked by hand: a name nested deeper than this under a `use` or an attribute reads as code. */
const USE_DEPTH = 6;

const role = (t: Flat, n: number): Role => {
    const p = t.parent[n];
    if (p < 0) return { kind: "bare", expr: n };
    const pt = t.type[p];
    const f = t.field[n];
    const ty = t.type[n];
    if (pt === "token_tree") return macroRole(t, n);
    // A declaration's own name, an associated item's or an enum variant's among them, names nothing.
    if (f === "name" && DECLARATIONS.has(pt)) return { kind: "decl" };
    if (pt === "field_expression" && f === "field") return { kind: "member", receiver: child(t, p, "value"), expr: p };
    if ((pt === "scoped_identifier" || pt === "scoped_type_identifier") && f === "name") return { kind: "path", receiver: child(t, p, "path"), expr: p };
    if (ty === "field_identifier" || ty === "shorthand_field_identifier") return { kind: "skip" };
    if (pt === "macro_invocation" || pt === "attribute" || pt === "meta_item") return { kind: "skip" };
    if (closest(t, p, (x) => USES_AND_ATTRIBUTES.has(t.type[x]), USE_DEPTH) >= 0) return { kind: "skip" };
    if (ty === "identifier" && textOf(t, n) === "Self") return { kind: "skip" };
    return { kind: "bare", expr: n };
};

/** Inside a macro's tokens: only the standard expression macros, and only the calls `f(`, `self.f(`, `x.f(` and `T::f(`, of names its tokens don't bind. */
const macroRole = (t: Flat, n: number): Role => {
    const macro = expressionMacro(t, n);
    if (macro < 0 || t.type[n] !== "identifier" || !opensCall(t, t.next[n])) return { kind: "skip" };
    const bound = macroBound(t, macro);
    const prev = prevSibling(t, n);
    const before = prev >= 0 ? prevSibling(t, prev) : -1;
    const joint = prev >= 0 && !t.named[prev] ? t.type[prev] : "";
    if (joint === ".") return !loneReceiver(t, before) || (t.type[before] === "identifier" && bound.has(textOf(t, before))) ? { kind: "skip" } : { kind: "member", receiver: before, expr: n };
    if (joint === "::") return before < 0 || t.type[before] !== "identifier" || !loneReceiver(t, before) ? { kind: "skip" } : { kind: "path", receiver: before, expr: n };
    return bound.has(textOf(t, n)) ? { kind: "skip" } : { kind: "bare", expr: n };
};

const isCallee = (t: Flat, e: number) => {
    if (t.type[t.parent[e]] === "token_tree") return opensCall(t, t.next[e]);
    const up = t.parent[e];
    // `f::<T>(...)`: the call holds the generic function.
    const x = up >= 0 && t.type[up] === "generic_function" && t.field[e] === "function" ? up : e;
    const p = t.parent[x];
    return p >= 0 && t.type[p] === "call_expression" && t.field[x] === "function";
};

const withAttributes = (t: Flat, n: number): number => {
    const above = prevSibling(t, n);
    return above >= 0 && t.type[above] === "attribute_item" ? withAttributes(t, above) : n;
};

const unit: RuleTable["unit"] = (t, capture, node) => {
    const ty = t.type[node];
    const outer = withAttributes(t, node);
    if ((capture === "definition.function" || capture === "definition.method") && ty === "function_item") return { kind: "function", nameNode: child(t, node, "name"), outer };
    if (capture === "definition.class" && (ty === "struct_item" || ty === "enum_item" || ty === "union_item" || ty === "type_item")) return { kind: "type", nameNode: child(t, node, "name"), outer };
    if (capture === "definition.interface" && ty === "trait_item") return { kind: "type", nameNode: child(t, node, "name"), outer };
    if (capture === "definition.module" && ty === "mod_item" && child(t, node, "body") >= 0) return { kind: "namespace", nameNode: child(t, node, "name"), outer };
    return null;
};

const lastSegment = (t: Flat, x: number, wrappers: ReadonlySet<string>): number => {
    if (x >= 0 && wrappers.has(t.type[x])) return lastSegment(t, child(t, x, "type"), wrappers);
    return x >= 0 && t.type[x] === "scoped_type_identifier" ? child(t, x, "name") : x;
};

const IMPL_WRAPPERS: ReadonlySet<string> = new Set(["generic_type", "reference_type"]);
const TRAIT_WRAPPERS: ReadonlySet<string> = new Set(["generic_type"]);

const implName = (t: Flat, n: number): number => {
    const x = lastSegment(t, child(t, n, "type"), IMPL_WRAPPERS);
    return x >= 0 && t.type[x] === "type_identifier" ? x : -1;
};

const traitName = (t: Flat, n: number): string => {
    const x = lastSegment(t, n, TRAIT_WRAPPERS);
    return x >= 0 ? textOf(t, x) : "";
};

type Scope = RuleTable["scope"];
const always = (kind: NonNullable<ReturnType<Scope>>): Scope => () => kind;
const ownParameters: Scope = (t, n) => (child(t, n, "type_parameters") >= 0 ? "block" : null);

const SCOPES = lookup<Scope>({
    function_item: always("function"),
    closure_expression: always("function"),
    impl_item: always("class"),
    trait_item: always("class"),
    mod_item: (t, n) => (child(t, n, "body") >= 0 ? "module" : null),
    block: always("block"),
    match_arm: always("block"),
    for_expression: always("block"),
    if_expression: always("block"),
    while_expression: always("block"),
    loop_expression: always("block"),
    // An item's generic parameters are its own.
    struct_item: ownParameters,
    enum_item: ownParameters,
    union_item: ownParameters,
    type_item: ownParameters,
    function_signature_item: ownParameters,
});

export const RUST_RULES: RuleTable = {
    unit,
    extraUnits: (t) => nodesWhere(t, (n) => t.type[n] === "impl_item" && implName(t, n) >= 0).map((n) => ({ kind: "class", nameNode: implName(t, n), outer: withAttributes(t, n), node: n })),
    cardName: (t, u, parent) => {
        if (t.type[u.node] === "impl_item") {
            const trait = child(t, u.node, "trait");
            return trait >= 0 ? `impl ${traitName(t, trait)} for ${u.name}` : `impl ${u.name}`;
        }
        return cardNameOf({ name: u.name, kind: u.kind, ...(parent ? { parent: parent.name } : {}) }, RUST.naming);
    },
    scope: (t, n) => SCOPES(t.type[n])?.(t, n) ?? null,
    binds,
    identifiers: new Set(["identifier", "type_identifier", "field_identifier"]),
    role,
    isCallee,
    isType: (t, n) => t.type[n] === "type_identifier",
    imports,
    classOf: (t, n) => (CLASSES.has(t.type[n]) ? { bases: [] } : null),
};
