/**
 * A member of a type inside a method is no card: C# has none there but local functions. A site inside `#if`, `#elif`
 * or `#else` names nothing: some builds don't compile it.
 */

import type { Emit, Role, RuleTable } from "../../engine/rule-table.ts";
import { lookup } from "../../core/maps.ts";
import { ancestorOfType, child, childOfType, children, closest, type Flat, hasToken, namedChildren, nodesWhere, textOf } from "../../engine/syntax.ts";
import { bare, conditionOf, conditional, fieldOr, genericOf, initializerOf, isMember, isNameof, isVar, paramsOf, TYPE_DECLARATIONS, typeKindOf } from "./nodes.ts";

const DEFINITIONS = lookup<string>({ "definition.class": "class_declaration", "definition.interface": "interface_declaration", "definition.method": "method_declaration" });

const unit: RuleTable["unit"] = (t, capture, node) => {
    if (DEFINITIONS(capture) !== t.type[node] || !isMember(t, node)) return null;
    return { kind: TYPE_DECLARATIONS.has(t.type[node]) ? "class" : "function", nameNode: child(t, node, "name"), outer: node };
};

const EXTRA = lookup<"class" | "function">({ struct_declaration: "class", record_declaration: "class", enum_declaration: "class", constructor_declaration: "function", property_declaration: "function" });

const extraUnits: RuleTable["extraUnits"] = (t) =>
    nodesWhere(t, (n) => EXTRA(t.type[n]) !== undefined).flatMap((n) => {
        const kind = EXTRA(t.type[n]);
        return kind && isMember(t, n) && child(t, n, "name") >= 0 ? [{ kind, nameNode: child(t, n, "name"), outer: n, node: n }] : [];
    });

const cardName: RuleTable["cardName"] = (t, u, parent) => {
    const ty = t.type[u.node];
    const kind = typeKindOf(ty);
    if (kind) return `${kind} ${u.name}`;
    if (ty === "constructor_declaration" || !parent) return `${u.name}()`;
    return ty === "property_declaration" ? `${parent.name}.${u.name}` : `${parent.name}.${u.name}()`;
};

const FUNCTIONS: ReadonlySet<string> = new Set([
    "method_declaration",
    "constructor_declaration",
    "destructor_declaration",
    "operator_declaration",
    "conversion_operator_declaration",
    "local_function_statement",
    "lambda_expression",
    "anonymous_method_expression",
    "property_declaration",
    "indexer_declaration",
    "event_declaration",
    "accessor_declaration",
    "delegate_declaration",
]);

/** Scopes of locals: a switch statement's sections share one (C# spec 13.8.3). */
const BLOCKS: ReadonlySet<string> = new Set(["block", "for_statement", "foreach_statement", "using_statement", "fixed_statement", "catch_clause", "switch_body", "switch_expression_arm", "query_expression"]);

/** Statements whose declarations are locals: a field's or an event's are members. */
const LOCAL_DECLARATIONS: ReadonlySet<string> = new Set(["local_declaration_statement", "using_statement", "for_statement", "fixed_statement"]);

/** tree-sitter writes a `params` parameter's name straight in the list. */
const bindParam = (t: Flat, list: number, c: number, emit: Emit): void => {
    const name = child(t, c, "name");
    if (t.type[c] === "parameter" && name >= 0) {
        emit(name, "param", isVar(t, child(t, c, "type")) ? {} : { typeNode: child(t, c, "type") });
        return;
    }
    if (t.field[c] !== "name") return;
    const p = paramsOf(t, list).find((x) => x.name === bare(textOf(t, c)));
    emit(c, "param", p ? { typeNode: p.type } : {});
};

type Binder = (t: Flat, n: number, emit: Emit) => void;

const bindTyped: Binder = (t, n, emit) => {
    const name = child(t, n, "name");
    const type = child(t, n, "type");
    if (name >= 0) emit(name, "local", isVar(t, type) ? {} : { typeNode: type });
};

const bindRange: Binder = (t, n, emit) => {
    const id = fieldOr(t, n, "name", "identifier");
    if (id >= 0) emit(id, "local");
};

const bindIdentifiers: Binder = (t, n, emit) => namedChildren(t, n).filter((c) => t.type[c] === "identifier").forEach((c) => emit(c, "local"));

const bindParams: Binder = (t, n, emit) => children(t, n).forEach((c) => bindParam(t, n, c, emit));

const BINDERS = lookup<Binder>({
    type_parameter: (t, n, emit) => emit(child(t, n, "name"), "type"),
    parameter_list: bindParams,
    bracketed_parameter_list: bindParams,
    implicit_parameter: (_, n, emit) => emit(n, "param"),
    // A setter's value.
    accessor_declaration: (t, n, emit) => {
        const kw = child(t, n, "name");
        if (kw >= 0 && ["set", "init", "add", "remove"].includes(textOf(t, kw))) emit(kw, "param", { name: "value" });
    },
    variable_declarator: (t, n, emit) => {
        const decl = t.parent[n];
        const name = child(t, n, "name");
        if (t.type[decl] !== "variable_declaration" || !LOCAL_DECLARATIONS.has(t.type[t.parent[decl]]) || name < 0) return;
        const type = child(t, decl, "type");
        emit(name, "local", isVar(t, type) ? { init: initializerOf(t, n) } : { typeNode: type });
    },
    foreach_statement: (t, n, emit) => {
        const left = child(t, n, "left");
        const type = child(t, n, "type");
        if (left >= 0 && t.type[left] === "identifier") emit(left, "local", isVar(t, type) ? {} : { typeNode: type });
    },
    catch_declaration: bindTyped,
    declaration_expression: bindTyped,
    declaration_pattern: bindTyped,
    recursive_pattern: bindTyped,
    from_clause: bindRange,
    let_clause: bindRange,
    join_clause: bindRange,
    join_into_clause: bindRange,
    local_function_statement: (t, n, emit) => emit(child(t, n, "name"), "def"),
    // A query's continuation, `into g`: a range variable of the rest of the query.
    query_expression: bindIdentifiers,
    var_pattern: bindIdentifiers,
    tuple_pattern: bindIdentifiers,
    parenthesized_variable_designation: bindIdentifiers,
});

/** The names a node binds, each as C# compares it (`@x` is `x`); a `typeNode` or `init` of -1 is none. */
const binds = (t: Flat, n: number, write: Emit) => {
    const bind = BINDERS(t.type[n]);
    if (bind) bind(t, n, (node, kind, opts = {}) => write(node, kind, { ...opts, name: opts.name ?? bare(textOf(t, node)) }));
};

const NAMED: ReadonlySet<string> = new Set([
    ...TYPE_DECLARATIONS,
    "delegate_declaration",
    "method_declaration",
    "constructor_declaration",
    "destructor_declaration",
    "property_declaration",
    "event_declaration",
    "enum_member_declaration",
    "variable_declarator",
    "parameter",
    "parameter_list",
    "bracketed_parameter_list",
    "type_parameter",
    "local_function_statement",
    "catch_declaration",
    "declaration_expression",
    "declaration_pattern",
    "recursive_pattern",
    "var_pattern",
    "tuple_pattern",
    "parenthesized_variable_designation",
    "from_clause",
    "tuple_element",
    "accessor_declaration",
    "extern_alias_directive",
    "using_directive",
    "argument",
]);

const NO_CODE: ReadonlySet<string> = new Set([
    "using_directive",
    "extern_alias_directive",
    "attribute_list",
    "global_attribute",
    "labeled_statement",
    "goto_statement",
    "preproc_if",
    "preproc_elif",
    "preproc_pragma",
    "preproc_line",
    "preproc_define",
    "preproc_undef",
    "type_parameter_constraints_clause",
    "calling_convention",
]);

/**
 * Whether a node sits in code whose names this table doesn't read: `NO_CODE`, a namespace's name, `nameof(…)`, a
 * property pattern's member names (`{ Name: "x" }`, of the pattern's type), a top-level statement (in a `Program`
 * class other files may add to). Asked for every identifier.
 */
const noCode = (t: Flat, n: number): boolean => closest(t, n, (x) => t.parent[x] >= 0 && holdsNoCode(t, x, t.parent[x])) >= 0;

const holdsNoCode = (t: Flat, x: number, p: number): boolean => {
    const pt = t.type[p];
    return (
        (NO_CODE.has(pt) && !(pt.startsWith("preproc") && t.field[x] !== "condition")) ||
        pt === "global_statement" ||
        (pt === "subpattern" && namedChildren(t, p)[0] === x && namedChildren(t, p).length > 1) ||
        ((pt === "namespace_declaration" || pt === "file_scoped_namespace_declaration") && t.field[x] === "name") ||
        (pt === "invocation_expression" && t.field[x] === "arguments" && isNameof(t, p))
    );
};

const ACCESSOR_PARTS: ReadonlySet<string> = new Set(["accessor_declaration", "property_declaration"]);
const inAccessor = (t: Flat, n: number): boolean => ancestorOfType(t, n, ACCESSOR_PARTS) >= 0;

const receiverOf = (t: Flat, access: number): number => {
    if (t.type[access] === "member_access_expression") {
        const e = child(t, access, "expression");
        return e >= 0 ? e : t.first[access];
    }
    // `x?.f`: the binding sits in the conditional access whose condition is x.
    const cond = t.parent[access];
    return t.type[cond] === "conditional_access_expression" ? conditionOf(t, cond) : -1;
};

/** Where an unnamed identifier declares a range variable: `let x`, `join x`, `into g`. */
const RANGE_CLAUSES: ReadonlySet<string> = new Set(["let_clause", "join_clause", "join_into_clause", "query_expression"]);

const role = (t: Flat, n: number): Role => {
    const p = t.parent[n];
    if (p < 0 || conditional(t, n) || noCode(t, n)) return { kind: "skip" };
    const pt = t.type[p];
    const ty = t.type[n];
    if (ty === "this" || ty === "base") return pt === "constructor_initializer" ? { kind: "bare", expr: n } : { kind: "skip" };
    if (ty === "new") return pt === "implicit_object_creation_expression" ? { kind: "bare", expr: p } : { kind: "skip" };
    if (t.field[n] === "name" && NAMED.has(pt)) return { kind: "decl" };
    if (pt === "foreach_statement" && t.field[n] === "left") return { kind: "decl" };
    if (RANGE_CLAUSES.has(pt) && t.field[n] === "") return { kind: "decl" };
    if (pt === "explicit_interface_specifier" || pt === "alias_qualified_name") return { kind: "skip" };
    if (textOf(t, n) === "_" || isVar(t, n)) return { kind: "skip" };
    // `new { Name = x }`, `r with { Name = x }`: Name is a member of the type made; `field` in an accessor, its backing field.
    if ((pt === "anonymous_object_creation_expression" || pt === "with_initializer") && t.next[n] >= 0 && t.type[t.next[n]] === "=") return { kind: "decl" };
    if (textOf(t, n) === "field" && inAccessor(t, n)) return { kind: "skip" };
    // A generic name's site is its identifier; where it stands is its parent's.
    const e = genericOf(t, n);
    const ep = t.parent[e];
    const ept = t.type[ep];
    if ((ept === "member_access_expression" || ept === "member_binding_expression") && t.field[e] === "name") {
        const recv = receiverOf(t, ep);
        return recv >= 0 ? { kind: "member", receiver: recv, expr: e } : { kind: "skip" };
    }
    if (ept === "qualified_name" && t.field[e] === "name") return { kind: "path", receiver: child(t, ep, "qualifier"), expr: e };
    // `new T { P = … }`, `x with { P = … }`: P is a member of what is made.
    if (ept === "assignment_expression" && t.field[e] === "left" && t.type[t.parent[ep]] === "initializer_expression") {
        const made = t.parent[t.parent[ep]];
        return t.type[made] === "object_creation_expression" || t.type[made] === "implicit_object_creation_expression" ? { kind: "member", receiver: made, expr: e } : { kind: "skip" };
    }
    return { kind: "bare", expr: e };
};

const callee = (t: Flat, e: number): number => {
    const x = genericOf(t, e);
    const p = t.parent[x];
    if (t.field[x] !== "name") return x;
    if (t.type[p] === "member_access_expression") return p;
    return t.type[p] === "member_binding_expression" ? t.parent[p] : x;
};

const isCallee = (t: Flat, e: number): boolean => {
    const ty = t.type[e];
    if (ty === "this" || ty === "base" || ty === "implicit_object_creation_expression") return true;
    const x = callee(t, e);
    const p = t.parent[x];
    if (t.type[p] === "invocation_expression" && t.field[x] === "function") return true;
    return creationOf(t, e) >= 0 || primaryBase(t, e) >= 0;
};

const typeEnd = (t: Flat, n: number): number => {
    const x = genericOf(t, n);
    return t.type[t.parent[x]] === "qualified_name" && t.field[x] === "name" ? t.parent[x] : x;
};

export const creationOf = (t: Flat, n: number): number => {
    const x = typeEnd(t, n);
    const p = t.parent[x];
    return t.type[p] === "object_creation_expression" && t.field[x] === "type" ? p : -1;
};

/** The arguments a base type of a primary constructor passes, `class C(int x) : B(x)`, or -1. */
export const primaryBase = (t: Flat, n: number): number => {
    const x = typeEnd(t, n);
    const p = t.parent[x];
    if (t.type[p] === "primary_constructor_base_type") return childOfType(t, p, "argument_list");
    if (t.type[p] !== "base_list") return -1;
    const siblings = children(t, p);
    const next = siblings.slice(siblings.indexOf(x) + 1).find((c) => t.named[c]);
    return next !== undefined && t.type[next] === "argument_list" ? next : -1;
};

const TYPE_PARENTS: ReadonlySet<string> = new Set(["type_argument_list", "base_list", "nullable_type", "array_type", "pointer_type", "ref_type", "scoped_type", "type_parameter_constraint", "primary_constructor_base_type", "typeof_expression"]);

const isType = (t: Flat, n: number): boolean => {
    const x = closest(t, genericOf(t, n), (y) => t.type[t.parent[y]] !== "qualified_name");
    const f = t.field[x];
    const pt = t.type[t.parent[x]];
    return f === "type" || f === "returns" || TYPE_PARENTS.has(pt) || ((pt === "as_expression" || pt === "is_expression") && f === "right");
};

export const CSHARP_RULES: RuleTable = {
    unit,
    extraUnits,
    cardName,
    scope: (t, n) => {
        const ty = t.type[n];
        if (TYPE_DECLARATIONS.has(ty)) return "class";
        if (FUNCTIONS.has(ty)) return "function";
        return BLOCKS.has(ty) ? "block" : null;
    },
    binds,
    identifiers: new Set(["identifier", "this", "base", "new"]),
    role,
    isCallee,
    isType,
    imports: () => [],
};

export const isUsing = (t: Flat, n: number): boolean => t.type[n] === "using_directive" || t.type[n] === "extern_alias_directive" || (t.type[n] === "global_statement" && hasToken(t, n, "using"));
