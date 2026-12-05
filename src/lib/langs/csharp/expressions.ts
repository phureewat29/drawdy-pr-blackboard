import { memoize } from "../../../vendor/es-toolkit.ts";
import type { RulesBinding, RulesScope } from "../../engine/rule-table.ts";
import { firstResult } from "../../core/lists.ts";
import { lookup } from "../../core/maps.ts";
import { cycleScope } from "../../core/memo.ts";
import { child, closest, namedChildren, textOf, type Flat } from "../../engine/syntax.ts";
import { scopesAround, type CFile, type CMember, type CType } from "./files.ts";
import { memberLookup, soleMember, typesAround, type Lookup, type Via } from "./members.ts";
import { argsOf, bare, conditionOf, genericOf, hasModifier, holdsDirective, isNameof, isVar, swallows, tight } from "./nodes.ts";
import { binaryType, integerType, prefixType, realType, variable } from "./numeric.ts";
import { methodOf, typeArgsOf, type ArgT, type Form } from "./overloads.ts";
import { BOOL, staticType, STRING, UNTYPED, type SType } from "./static-types.ts";
import { supersOf, typeAt, typeName, type TypeRes } from "./type-names.ts";

/** valueOf, exprType and callOf read one another across a cycle: one scope per program, the one each CFile holds. */
const scopeOf = memoize((_: CFile["program"]) => cycleScope(), { cache: new WeakMap() });
const perKey = <V>(cycle: V, make: (file: CFile, n: number) => V): ((file: CFile, n: number) => V) => {
    const cacheOf = memoize((p: CFile["program"]) => scopeOf(p).perKey(cycle, make), { cache: new WeakMap() });
    return (file, n) => cacheOf(file.program)(file, n);
};

/** What a simple name means at a node, in this order (C# spec 12.8.4): a binding of the code around it, a member of a type around it, a type. */
type Meaning = { k: "local"; b: RulesBinding } | { k: "member"; T: CType; found: Lookup } | { k: "type"; res: TypeRes } | { k: "unknown" };
const UNSURE: Meaning = { k: "unknown" };

/** What a name means in one scope around it, or null when the search goes on outward. */
const meaningIn = (s: RulesScope, name: string): Meaning | null => {
    const bs = s.names.get(name) ?? [];
    // A type parameter, which a type around declares before its members (C# spec 12.8.4); a primary constructor's parameter, which a member may hide or not.
    if (bs.some((b) => b.kind === "type") || (s.kind === "class" && bs.length > 0)) return UNSURE;
    if (s.kind === "class" || bs.length === 0) return null;
    return bs.length === 1 ? { k: "local", b: bs[0] } : UNSURE;
};

/** Where the search for a member stops: the first type around whose lookup finds the name, or can't tell. */
const typeAround = (cf: CFile, n: number, name: string): { T: CType; found: Lookup } | undefined =>
    firstResult(typesAround(cf, n), (T) => {
        const found = memberLookup(T, name, cf, n, "self");
        return found.levels.length > 0 || !found.complete ? { T, found } : null;
    });

export const meaningOf = (cf: CFile, n: number, name: string): Meaning => {
    const local = firstResult(scopesAround(cf, n), (s) => meaningIn(s, name));
    if (local) return local;
    const hit = typeAround(cf, n, name);
    if (!hit) return { k: "type", res: typeName(cf, n, name, 0) };
    return hit.found.levels.length > 0 ? { k: "member", T: hit.T, found: hit.found } : UNSURE;
};

/** Statements whose pattern and out variables stay in scope after them, in their block. */
const LEAKY: ReadonlySet<string> = new Set(["expression_statement", "local_declaration_statement", "if_statement", "return_statement", "throw_statement", "yield_statement"]);

const PATTERN_DECLARATIONS: ReadonlySet<string> = new Set(["declaration_pattern", "recursive_pattern", "declaration_expression"]);

const pastScope = (t: Flat, decl: number, at: number): boolean => {
    if (!PATTERN_DECLARATIONS.has(t.type[decl])) return false;
    const stmt = closest(t, decl, (x) => x <= 0 || t.type[x].endsWith("_statement"));
    const inside = t.start[stmt] <= t.start[at] && t.end[at] <= t.end[stmt];
    return !inside && !LEAKY.has(t.type[stmt]);
};

const bindingType = (cf: CFile, b: RulesBinding, at: number): SType => {
    const t = cf.t;
    const decl = t.parent[b.node];
    if (pastScope(t, decl, at)) return UNTYPED;
    const constant = t.type[decl] === "variable_declarator" && hasModifier(t, t.parent[t.parent[decl]], "const");
    if (b.typeNode >= 0) return constant ? staticType(cf, b.typeNode) : variable(staticType(cf, b.typeNode));
    if (b.init >= 0) return variable(exprType(cf, b.init));
    return UNTYPED;
};

const typeOfMember = (m: CMember): SType => {
    if (m.kind === "constant") return m.owner.kind === "enum" ? { k: "type", t: m.owner } : staticType(m.owner.file, m.type);
    return m.kind === "field" || m.kind === "property" || m.kind === "event" ? variable(staticType(m.owner.file, m.type)) : UNTYPED;
};

type Val = { k: "value"; type: SType; self: boolean } | { k: "type"; t: CType } | { k: "unknown" };
const NOTHING: Val = { k: "unknown" };

const fromRes = (r: TypeRes): Val => (r.k === "type" ? { k: "type", t: r.t } : NOTHING);

/** A generic nested type never names a bare name. */
const memberVal = (x: CMember | undefined): Val => {
    if (!x) return NOTHING;
    if (x.kind !== "type") return { k: "value", type: typeOfMember(x), self: false };
    return x.nested && x.arity === 0 ? { k: "type", t: x.nested } : NOTHING;
};

export const reach = (v: Val): { T: CType; via: Via } | null => {
    if (v.k === "type") return { T: v.t, via: "type" };
    return v.k === "value" && v.type.k === "type" ? { T: v.type.t, via: v.self ? "self" : "value" } : null;
};

type ValRule = (cf: CFile, e: number) => Val;

const nameVal: ValRule = (cf, e) => {
    const m = meaningOf(cf, e, bare(textOf(cf.t, e)));
    if (m.k === "local") return { k: "value", type: bindingType(cf, m.b, e), self: false };
    if (m.k === "type") return fromRes(m.res);
    return m.k === "member" ? memberVal(soleMember(m.found)) : NOTHING;
};

const memberAccessVal: ValRule = (cf, e) => {
    const t = cf.t;
    const q = child(t, e, "expression");
    const nameNode = child(t, e, "name");
    if (t.type[q] === "base" || t.type[nameNode] !== "identifier") return NOTHING;
    const r = reach(valueOf(cf, q));
    return r ? memberVal(soleMember(memberLookup(r.T, bare(textOf(t, nameNode)), cf, nameNode, r.via))) : NOTHING;
};

const typeVal: ValRule = (cf, e) => fromRes(typeAt(cf, e));

const exprVal: ValRule = (cf, e) => {
    const type = exprType(cf, e);
    return type.k === "unknown" ? NOTHING : { k: "value", type, self: false };
};

const VALUE_OF = lookup<ValRule>({
    this: (cf, e) => {
        const T = typesAround(cf, e)[0];
        return T ? { k: "value", type: { k: "type", t: T }, self: true } : NOTHING;
    },
    identifier: nameVal,
    generic_name: typeVal,
    qualified_name: typeVal,
    parenthesized_expression: (cf, e) => valueOf(cf, namedChildren(cf.t, e)[0] ?? -1),
    member_access_expression: memberAccessVal,
});

export const valueOf: (cf: CFile, e: number) => Val = perKey(NOTHING, (cf, e) => (VALUE_OF(cf.t.type[e]) ?? exprVal)(cf, e));

const calleeName = (t: Flat, fn: number): number => {
    const x = t.type[fn] === "member_access_expression" ? child(t, fn, "name") : fn;
    const id = t.type[x] === "generic_name" ? (namedChildren(t, x)[0] ?? -1) : x;
    return t.type[id] === "identifier" ? id : -1;
};

type TypeRule = (cf: CFile, e: number) => SType;

const literalType = (read: (text: string) => SType): TypeRule => (cf, e) => read(textOf(cf.t, e));
const stringType = literalType((text) => (/u8$/i.test(text) ? UNTYPED : STRING));
const firstChildType: TypeRule = (cf, e) => exprType(cf, namedChildren(cf.t, e)[0] ?? -1);
const createdType: TypeRule = (cf, e) => variable(staticType(cf, child(cf.t, e, "type")));
const fnType: TypeRule = () => ({ k: "fn" });
const untyped: TypeRule = () => UNTYPED;

const valueType: TypeRule = (cf, e) => {
    const v = valueOf(cf, e);
    return v.k === "value" ? v.type : UNTYPED;
};

const defaultType: TypeRule = (cf, e) => {
    const ty = child(cf.t, e, "type");
    const s: SType = ty >= 0 ? staticType(cf, ty) : { k: "default" };
    return s.k === "prim" ? { k: "prim", name: s.name, value: 0 } : s;
};

const castType: TypeRule = (cf, e) => {
    const s = staticType(cf, child(cf.t, e, "type"));
    const inner = exprType(cf, child(cf.t, e, "value"));
    if (s.k !== "prim") return s;
    return inner.k === "prim" && inner.variable ? { k: "prim", name: s.name, variable: true } : { k: "prim", name: s.name };
};

const prefixedType: TypeRule = (cf, e) => {
    const t = cf.t;
    const operand = namedChildren(t, e)[0] ?? -1;
    return prefixType(t.type[t.first[e]], exprType(cf, operand), t.type[operand] === "integer_literal" ? textOf(t, operand) : null);
};

const postfixedType: TypeRule = (cf, e) => {
    const t = cf.t;
    const operand = namedChildren(t, e)[0] ?? -1;
    const op = t.type[t.next[operand]];
    const a = exprType(cf, operand);
    if (op === "!") return a;
    return (op === "++" || op === "--") && a.k === "prim" ? variable(a) : UNTYPED;
};

const invocationType: TypeRule = (cf, e) => {
    const t = cf.t;
    const fn = child(t, e, "function");
    if (isNameof(t, e)) return STRING;
    // `x?.M()`: M's result, or null.
    if (t.type[fn] === "conditional_access_expression") return UNTYPED;
    const name = calleeName(t, fn);
    const m = name >= 0 ? callOf(cf, name) : null;
    return m && m.kind === "method" ? variable(staticType(m.owner.file, m.type)) : UNTYPED;
};

const EXPR_TYPE = lookup<TypeRule>({
    integer_literal: literalType(integerType),
    real_literal: literalType(realType),
    character_literal: () => ({ k: "prim", name: "char" }),
    boolean_literal: () => BOOL,
    null_literal: () => ({ k: "null" }),
    string_literal: stringType,
    verbatim_string_literal: stringType,
    raw_string_literal: stringType,
    default_expression: defaultType,
    this: valueType,
    identifier: valueType,
    member_access_expression: valueType,
    parenthesized_expression: firstChildType,
    checked_expression: firstChildType,
    cast_expression: castType,
    // `x as T`, `x is T`: unless tree-sitter took a looser operator into them (`a ?? b as T`, `x is null || y`).
    as_expression: (cf, e) => (tight(cf.t, child(cf.t, e, "left")) ? staticType(cf, child(cf.t, e, "right")) : UNTYPED),
    is_expression: (cf, e) => (tight(cf.t, child(cf.t, e, "left")) ? BOOL : UNTYPED),
    is_pattern_expression: (cf, e) => (tight(cf.t, child(cf.t, e, "expression")) && !swallows(cf.t, child(cf.t, e, "pattern")) ? BOOL : UNTYPED),
    object_creation_expression: createdType,
    array_creation_expression: createdType,
    lambda_expression: fnType,
    anonymous_method_expression: fnType,
    binary_expression: (cf, e) => binaryType(cf.t.type[child(cf.t, e, "operator")], exprType(cf, child(cf.t, e, "left")), exprType(cf, child(cf.t, e, "right"))),
    prefix_unary_expression: prefixedType,
    postfix_unary_expression: postfixedType,
    invocation_expression: invocationType,
});

/** Only where the form says it for sure: never a u8 or an interpolated string's (other types), nor a target-typed form's (`new()`, `a ? b : c`, a switch, a collection, a tuple, `throw`). */
const exprType: (cf: CFile, e: number) => SType = perKey(UNTYPED, (cf, e) => (e < 0 ? UNTYPED : (EXPR_TYPE(cf.t.type[e]) ?? untyped)(cf, e)));

export const baseOf = (cf: CFile, n: number): CType | null => {
    const T = typesAround(cf, n)[0];
    const b = T ? supersOf(T).base : null;
    return b && !("lib" in b) ? b : null;
};

const takesAnyType = (t: Flat, expr: number): boolean => {
    if (t.type[expr] === "declaration_expression") return isVar(t, child(t, expr, "type"));
    return t.type[expr] === "identifier" && textOf(t, expr) === "_";
};

const argType = (cf: CFile, expr: number): SType => (cf.t.type[expr] === "declaration_expression" ? staticType(cf, child(cf.t, expr, "type")) : exprType(cf, expr));

export const argTypes = (cf: CFile, list: number): ArgT[] => {
    const t = cf.t;
    return argsOf(t, list).map((a) => {
        const anyOut = a.mod === "out" && takesAnyType(t, a.expr);
        return { type: anyOut ? UNTYPED : argType(cf, a.expr), mod: a.mod, name: a.name, anyOut, handler: /\$@?"|@\$"/.test(textOf(t, a.expr)) };
    });
};

type Target = { call: number; found: Lookup; form: Form };

const boundLocally = (cf: CFile, n: number, name: string): boolean => scopesAround(cf, n).some((s) => (s.names.get(name) ?? []).some((b) => b.kind !== "type"));

const bareTarget = (cf: CFile, n: number, call: number, name: string): Target | null => {
    if (boundLocally(cf, n, name)) return null;
    const hit = typeAround(cf, n, name);
    return hit && hit.found.levels.length > 0 ? { call, found: hit.found, form: "bare" } : null;
};

const memberCall = (t: Flat, e: number): { call: number; recv: number } | null => {
    const p = t.parent[e];
    if (t.type[p] === "member_access_expression") return { call: t.parent[p], recv: child(t, p, "expression") };
    if (t.type[p] !== "member_binding_expression") return null;
    const cond = t.parent[p];
    return { call: t.parent[cond], recv: t.type[cond] === "conditional_access_expression" ? conditionOf(t, cond) : -1 };
};

const receiverForm = (cf: CFile, recv: number): { T: CType; form: Form } | null => {
    const t = cf.t;
    if (t.type[recv] === "base") {
        const T = baseOf(cf, recv);
        return T ? { T, form: "base" } : null;
    }
    const r = reach(valueOf(cf, recv));
    if (!r) return null;
    if (r.via === "type") return { T: r.T, form: "type" };
    // `Color.M()` where Color is a value of a type named Color: either may be meant (C# spec 12.8.7.2).
    return { T: r.T, form: t.type[recv] === "identifier" && bare(textOf(t, recv)) === r.T.name ? "both" : "value" };
};

const VIA: Record<Form, Via> = { bare: "self", base: "self", type: "type", value: "value", both: "value" };

const memberTarget = (cf: CFile, n: number, e: number, name: string): Target | null => {
    const at = memberCall(cf.t, e);
    if (!at || cf.t.type[at.call] !== "invocation_expression" || at.recv < 0) return null;
    const r = receiverForm(cf, at.recv);
    return r ? { call: at.call, found: memberLookup(r.T, name, cf, n, VIA[r.form]), form: r.form } : null;
};

export const callOf: (cf: CFile, nameNode: number) => CMember | null = perKey(null, (cf, n) => {
    const t = cf.t;
    const e = genericOf(t, n);
    const targs = typeArgsOf(cf, e !== n ? e : -1);
    const name = bare(textOf(t, n));
    const target = t.type[t.parent[e]] === "invocation_expression" ? bareTarget(cf, n, t.parent[e], name) : memberTarget(cf, n, e, name);
    if (!target) return null;
    const list = child(t, target.call, "arguments");
    return holdsDirective(t, list) ? null : methodOf(cf, n, target.found, argTypes(cf, list), targs, target.form);
});
