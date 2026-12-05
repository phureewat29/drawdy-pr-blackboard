// `exprType`, `exprVal` and `callOf` resolve each other: each is cached per node, a cycle reading as not known.

import { memoize } from "../../../vendor/es-toolkit.ts";
import type { RulesBinding, RulesScope } from "../../engine/rule-table.ts";
import { firstResult } from "../../core/lists.ts";
import { lookup } from "../../core/maps.ts";
import { cycleScope } from "../../core/memo.ts";
import { child, namedChildren, textOf, type Flat } from "../../engine/syntax.ts";
import type { Recv } from "./access.ts";
import { pick, resultView, unqualified, type Args } from "./calls.ts";
import { isIface, type JFile, type JType } from "./files.ts";
import { boundOf } from "./generics.ts";
import type { Lib } from "./library.ts";
import { fieldOf, fieldStatic, fieldType, methodsOf, type JField, type JMethod } from "./members.ts";
import { anonymousBody, argCount, dimsOf, namesOf, qualifiedCreation, typeParts } from "./nodes.ts";
import { classAround, inBody, scopesUp, typeParameterOf, variablesSeen } from "./scopes.ts";
import { bindingDims, staticType } from "./signatures.ts";
import { promote, promoted, refTo, sameType, UNTYPED, type SType } from "./static-types.ts";
import { fqnType, memberType, ownerOf, resolveParts, superclassOf, typeName, typeOfNode, type TypeRes } from "./type-names.ts";

/** The three share one scope per program: the one object every JFile of it holds. */
const scopeOf = memoize((_: JFile["program"]) => cycleScope(), { cache: new WeakMap() });
const perKey = <V>(cycle: V, make: (file: JFile, n: number) => V): ((file: JFile, n: number) => V) => {
    const cacheOf = memoize((p: JFile["program"]) => scopeOf(p).perKey(cycle, make), { cache: new WeakMap() });
    return (file, n) => cacheOf(file.program)(file, n);
};

/** `value`'s type is null where it isn't one read. */
type Val = { k: "value"; t: JType | null } | { k: "type"; res: TypeRes } | { k: "package"; name: string } | { k: "unknown" };
const UNSURE: Val = { k: "unknown" };

export const typeOf = (v: Val): JType | null => {
    if (v.k === "value") return v.t;
    return v.k === "type" && v.res.k === "type" ? v.res.t : null;
};

const STRING: SType = { k: "ref", key: "java.lang.String" };
const BOOLEAN: SType = { k: "prim", name: "boolean" };
const BOOLEAN_OPERATORS: ReadonlySet<string> = new Set(["==", "!=", "<", ">", "<=", ">=", "&&", "||"]);
const LAMBDA_PARAMETERS: ReadonlySet<string> = new Set(["identifier", "formal_parameter", "spread_parameter"]);

const lambdaArity = (t: Flat, e: number): number => {
    const ps = child(t, e, "parameters");
    if (ps < 0) return 0;
    if (t.type[ps] === "identifier") return 1;
    return namedChildren(t, ps).filter((c) => LAMBDA_PARAMETERS.has(t.type[c])).length;
};

const intLiteral = (jf: JFile, e: number): SType => ({ k: "prim", name: /[lL]$/.test(textOf(jf.t, e)) ? "long" : "int" });
const floatLiteral = (jf: JFile, e: number): SType => ({ k: "prim", name: /[fF]$/.test(textOf(jf.t, e)) ? "float" : "double" });
const isBoolean = (): SType => BOOLEAN;
const firstChildType = (jf: JFile, e: number): SType => exprType(jf, namedChildren(jf.t, e)[0] ?? -1);

const EXPR_TYPES = lookup<(jf: JFile, e: number) => SType>({
    decimal_integer_literal: intLiteral,
    hex_integer_literal: intLiteral,
    octal_integer_literal: intLiteral,
    binary_integer_literal: intLiteral,
    decimal_floating_point_literal: floatLiteral,
    hex_floating_point_literal: floatLiteral,
    character_literal: () => ({ k: "prim", name: "char" }),
    true: isBoolean,
    false: isBoolean,
    instanceof_expression: isBoolean,
    string_literal: () => STRING,
    null_literal: () => ({ k: "null" }),
    class_literal: () => ({ k: "ref", key: "java.lang.Class" }),
    lambda_expression: (jf, e) => ({ k: "fn", arity: lambdaArity(jf.t, e) }),
    method_reference: () => ({ k: "fn", arity: null }),
    this: (jf, e) => {
        const c = classAround(jf, e);
        return c ? refTo(c) : UNTYPED;
    },
    parenthesized_expression: firstChildType,
    cast_expression: (jf, e) => {
        const t = jf.t;
        const types = namedChildren(t, e).filter((c) => t.field[c] === "type");
        return types.length === 1 ? staticType(jf, types[0]) : UNTYPED;
    },
    object_creation_expression: (jf, e) => {
        const t = jf.t;
        const body = anonymousBody(t, e);
        const anon = body !== undefined ? jf.byNode.get(body) : undefined;
        if (anon) return refTo(anon);
        return qualifiedCreation(t, e) ? UNTYPED : staticType(jf, child(t, e, "type"));
    },
    array_creation_expression: (jf, e) => {
        const t = jf.t;
        return staticType(jf, child(t, e, "type"), namedChildren(t, e).filter((c) => t.field[c] === "dimensions").reduce((n, c) => n + dimsOf(t, c), 0));
    },
    identifier: (jf, e) => variableType(jf, e, textOf(jf.t, e)),
    field_access: (jf, e) => {
        const t = jf.t;
        const obj = child(t, e, "object");
        const field = child(t, e, "field");
        if (t.type[field] === "this") {
            const q = exprVal(jf, obj);
            return q.k === "type" && q.res.k === "type" ? refTo(q.res.t) : UNTYPED;
        }
        const T = typeOf(t.type[obj] === "super" ? superVal(jf, obj) : exprVal(jf, obj));
        const fd = T ? fieldOf(T, textOf(t, field)) : { complete: false };
        const self = selfOf(jf, obj);
        return T && fd.found && fd.found !== "unknown" ? fieldStatic(self ?? T, fd.found, self !== null) : UNTYPED;
    },
    method_invocation: (jf, e) => {
        const t = jf.t;
        const m = callOf(jf, child(t, e, "name"));
        if (!m || m.node < 0 || m.owner.k === "lib") return UNTYPED;
        const rt = child(m.owner.file.t, m.node, "type");
        const bound = resultView(jf, child(t, e, "name"), m, rt);
        return bound ? refTo(bound) : staticType(m.owner.file, rt);
    },
    array_access: (jf, e) => {
        const a = exprType(jf, child(jf.t, e, "array"));
        return a.k === "array" ? a.elem : UNTYPED;
    },
    binary_expression: (jf, e) => {
        const t = jf.t;
        const op = t.type[child(t, e, "operator")];
        if (BOOLEAN_OPERATORS.has(op)) return BOOLEAN;
        const a = exprType(jf, child(t, e, "left"));
        const b = exprType(jf, child(t, e, "right"));
        if (op === "+" && ((a.k === "ref" && a.key === STRING.key) || (b.k === "ref" && b.key === STRING.key))) return STRING;
        return a.k === "prim" && b.k === "prim" ? promoted(a.name, b.name, op) : UNTYPED;
    },
    unary_expression: (jf, e) => {
        const t = jf.t;
        const op = t.type[child(t, e, "operator")];
        if (op === "!") return BOOLEAN;
        const a = exprType(jf, child(t, e, "operand"));
        return a.k === "prim" && a.name !== "boolean" ? { k: "prim", name: promote(a.name) } : UNTYPED;
    },
    update_expression: firstChildType,
    assignment_expression: (jf, e) => exprType(jf, child(jf.t, e, "left")),
    ternary_expression: (jf, e) => {
        const a = exprType(jf, child(jf.t, e, "consequence"));
        const b = exprType(jf, child(jf.t, e, "alternative"));
        return sameType(a, b) ? a : UNTYPED;
    },
});

/** Only where the code shows it. */
const exprType: (jf: JFile, e: number) => SType = perKey(UNTYPED, (jf, e) => (e < 0 ? UNTYPED : (EXPR_TYPES(jf.t.type[e])?.(jf, e) ?? UNTYPED)));

/** `imports`: the static imports decide. */
type Variable = { k: "binding"; b: RulesBinding } | { k: "field"; T: JType; fd: JField | "unknown" } | { k: "unsure" } | { k: "imports" };

const fieldIn = (jf: JFile, n: number, s: RulesScope, name: string): Variable | undefined => {
    const T = jf.byNode.get(s.node);
    if (!T) return { k: "unsure" };
    if (!inBody(T, n)) return undefined;
    const fd = fieldOf(T, name);
    if (fd.found !== undefined) return { k: "field", T, fd: fd.found };
    return fd.complete ? undefined : { k: "unsure" };
};

const variableAt = (jf: JFile, n: number, name: string): Variable => {
    const at = jf.t.start[n];
    return (
        firstResult(scopesUp(jf, n), (s): Variable | undefined => {
            const vs = variablesSeen(jf, s, name, at);
            if (vs.length > 0) return vs.length === 1 ? { k: "binding", b: vs[0] } : { k: "unsure" };
            return s.kind === "class" ? fieldIn(jf, n, s, name) : undefined;
        }) ?? { k: "imports" }
    );
};

const bindingType = (jf: JFile, b: RulesBinding): SType => {
    if (b.typeNode >= 0) return staticType(jf, b.typeNode, bindingDims(jf.t, b));
    return b.init >= 0 ? exprType(jf, b.init) : UNTYPED;
};

const variableType = (jf: JFile, n: number, name: string): SType => {
    const v = variableAt(jf, n, name);
    if (v.k === "binding") return bindingType(jf, v.b);
    if (v.k === "field") return v.fd === "unknown" ? UNTYPED : fieldStatic(v.T, v.fd, true);
    if (v.k === "unsure") return UNTYPED;
    const sf = staticField(jf, name);
    return sf && sf !== "unknown" ? sf.static() : UNTYPED;
};

/** A name before `.` or `::` is a variable, a static import's field, a type, then a package (JLS 6.5.2). */
export const nameVal = (jf: JFile, n: number, name: string): Val => {
    const v = variableAt(jf, n, name);
    if (v.k === "binding") return { k: "value", t: typeOfBinding(jf, v.b) };
    if (v.k === "field") return { k: "value", t: v.fd === "unknown" ? null : fieldType(v.T, v.fd, true) };
    if (v.k === "unsure") return UNSURE;
    const sf = staticField(jf, name);
    if (sf === null) return UNSURE;
    if (sf !== undefined) return { k: "value", t: sf === "unknown" ? null : sf.type() };
    const res = typeName(jf, n, name);
    switch (res.k) {
        case "param":
        case "unknown":
            return UNSURE;
        case "none":
            return res.fqn ? { k: "type", res } : { k: "package", name };
        case "type":
        case "lib":
            return { k: "type", res };
        default: {
            const unread: never = res;
            return unread;
        }
    }
};

/** "unknown": a JDK type's. */
const isStaticField = (fd: JField | "unknown" | undefined): fd is JField | "unknown" => fd !== undefined && (fd === "unknown" || fd.isStatic);

/**
 * A single import's field shadows the rest; else an on-demand import's, as code that compiles has no second.
 * Undefined where none gives one, null where that isn't known.
 */
const staticField = (jf: JFile, name: string): JField | "unknown" | null | undefined => {
    // A field that isn't static is no static import's: the name is then the import's method or member type.
    const single = firstResult(
        jf.statics.filter((i) => i.local === name),
        (i): { field: JField | "unknown" | null } | undefined => {
            const c = ownerOf(fqnType(jf, namesOf(i.spec), true));
            if (!c) return { field: null };
            const fd = fieldOf(c, name);
            if (isStaticField(fd.found)) return { field: fd.found };
            return fd.complete ? undefined : { field: null };
        }
    );
    if (single) return single.field;
    // Read in order, stopping at a second field: what is read depends on the order it is asked in.
    const hits = jf.staticStars.reduce<{ found?: JField | "unknown"; complete: boolean }[] | null>((seen, i) => {
        if (seen === null) return null;
        const c = ownerOf(fqnType(jf, namesOf(i.spec), true));
        const fd = c ? fieldOf(c, name) : { complete: false };
        const first = seen.map((h) => h.found).find(isStaticField);
        return isStaticField(fd.found) && first !== undefined && first !== fd.found ? null : [...seen, fd];
    }, []);
    if (hits === null) return null;
    const found = hits.map((h) => h.found).find(isStaticField);
    if (found !== undefined) return found;
    return hits.every((h) => isStaticField(h.found) || h.complete) ? undefined : null;
};

/** A variable of a type variable's type, which is free where the variable is: the variable's bound's members. */
const declaredTypeOf = (jf: JFile, b: RulesBinding): JType | null => {
    const t = jf.t;
    if (bindingDims(t, b) > 0) return null;
    const tp = t.type[b.typeNode] === "type_identifier" ? typeParameterOf(jf, b.typeNode, textOf(t, b.typeNode)) : -1;
    return tp >= 0 ? boundOf(jf, tp) : typeOfNode(jf, b.typeNode);
};

const typeOfBinding = (jf: JFile, b: RulesBinding): JType | null => {
    if (b.typeNode >= 0) return declaredTypeOf(jf, b);
    if (b.init < 0) return null;
    const v = exprVal(jf, b.init);
    return v.k === "value" ? v.t : null;
};

const typeNamed = (jf: JFile, e: number): Val => ({ k: "type", res: resolveParts(jf, e, typeParts(jf.t, e)) });

const EXPR_VALS = lookup<(jf: JFile, e: number) => Val>({
    this: (jf, e) => ({ k: "value", t: classAround(jf, e) }),
    identifier: (jf, e) => nameVal(jf, e, textOf(jf.t, e)),
    type_identifier: typeNamed,
    generic_type: typeNamed,
    scoped_type_identifier: typeNamed,
    parenthesized_expression: (jf, e) => exprVal(jf, namedChildren(jf.t, e)[0] ?? -1),
    cast_expression: (jf, e) => {
        const t = jf.t;
        const types = namedChildren(t, e).filter((c) => t.field[c] === "type");
        return types.length === 1 ? { k: "value", t: typeOfNode(jf, types[0]) } : UNSURE;
    },
    object_creation_expression: (jf, e) => {
        const t = jf.t;
        const body = anonymousBody(t, e);
        if (body !== undefined) return { k: "value", t: jf.byNode.get(body) ?? null };
        return qualifiedCreation(t, e) ? UNSURE : { k: "value", t: typeOfNode(jf, child(t, e, "type")) };
    },
    field_access: (jf, e) => {
        const t = jf.t;
        const obj = child(t, e, "object");
        const field = child(t, e, "field");
        // `Outer.this`.
        if (t.type[field] === "this") {
            const q = exprVal(jf, obj);
            return q.k === "type" && q.res.k === "type" ? { k: "value", t: q.res.t } : UNSURE;
        }
        return memberVal(jf, t.type[obj] === "super" ? superVal(jf, obj) : exprVal(jf, obj), textOf(t, field), selfOf(jf, obj));
    },
    method_invocation: (jf, e) => {
        const t = jf.t;
        const m = callOf(jf, child(t, e, "name"));
        if (!m || m.node < 0 || m.owner.k === "lib") return UNSURE;
        // `Util.<Base>id(sub)`: the type argument written, not the argument's type.
        const i = child(t, e, "type_arguments") < 0 ? identityArg(m) : -1;
        if (i >= 0) {
            const v = exprVal(jf, namedChildren(t, child(t, e, "arguments"))[i] ?? -1);
            return v.k === "value" ? v : UNSURE;
        }
        const rt = child(m.owner.file.t, m.node, "type");
        const bound = resultView(jf, child(t, e, "name"), m, rt);
        return { k: "value", t: bound ?? (rt >= 0 ? typeOfNode(m.owner.file, rt) : null) };
    },
});

export const exprVal: (jf: JFile, e: number) => Val = perKey(UNSURE, (jf, e) => EXPR_VALS(jf.t.type[e])?.(jf, e) ?? UNSURE);

/**
 * `<T> T m(…, T x, …)`: the one parameter typed by the type variable the method returns, where no other parameter
 * names it; -1 otherwise. A call that stands alone, as a receiver or a `var`'s value, infers T from that argument alone.
 */
const identityArg = (m: JMethod): number => {
    if (m.owner.k === "lib" || m.node < 0 || m.varargs) return -1;
    const t = m.owner.file.t;
    const rt = child(t, m.node, "type");
    if (rt < 0 || t.type[rt] !== "type_identifier") return -1;
    const name = textOf(t, rt);
    if (!namedChildren(t, child(t, m.node, "type_parameters")).some((tp) => namedChildren(t, tp).some((c) => t.type[c] === "type_identifier" && textOf(t, c) === name))) return -1;
    const names = (n: number): boolean => n >= 0 && ((t.type[n] === "type_identifier" && textOf(t, n) === name) || namedChildren(t, n).some(names));
    const params = namedChildren(t, child(t, m.node, "parameters")).filter((c) => t.type[c] === "formal_parameter");
    const isT = (p: number): boolean => {
        const ty = child(t, p, "type");
        return t.type[ty] === "type_identifier" && textOf(t, ty) === name && child(t, p, "dimensions") < 0;
    };
    const typed = params.flatMap((p, i) => (isT(p) ? [i] : []));
    return typed.length === 1 && !params.some((p) => !isT(p) && names(child(t, p, "type"))) ? typed[0] : -1;
};

export const superVal = (jf: JFile, n: number): Val => {
    const c = classAround(jf, n);
    const s = c ? superclassOf(c) : null;
    return s && s.k !== "lib" ? { k: "value", t: s } : UNSURE;
};

/** `q.name`; `self`: the class whose own instance q is (`this`, `super`, `Outer.this`). */
const memberVal = (jf: JFile, q: Val, name: string, self: JType | null): Val => {
    if (q.k === "package") return packageMember(jf, q.name, name);
    const T = typeOf(q);
    if (!T) return UNSURE;
    const fd = fieldOf(T, name);
    if (fd.found !== undefined) return { k: "value", t: fd.found === "unknown" ? null : fieldType(self ?? T, fd.found, self !== null) };
    if (!fd.complete || q.k !== "type") return UNSURE;
    // A type's member type: `Outer.Inner`.
    const m = memberType(T, name);
    return m.found !== undefined ? { k: "type", res: m.found } : UNSURE;
};

const packageMember = (jf: JFile, pkg: string, name: string): Val => {
    const res = fqnType(jf, [...pkg.split("."), name]);
    if (res.k === "type") return { k: "type", res };
    return res.k === "none" && !/^[A-Z]/.test(name) ? { k: "package", name: `${pkg}.${name}` } : UNSURE;
};

export const selfOf = (jf: JFile, q: number): JType | null => {
    const t = jf.t;
    if (t.type[q] === "this" || t.type[q] === "super") return classAround(jf, q);
    if (t.type[q] !== "field_access" || t.type[child(t, q, "field")] !== "this") return null;
    const v = exprVal(jf, q);
    return v.k === "value" ? v.t : null;
};

export const argsOf = (jf: JFile, call: number): Args => () => namedChildren(jf.t, child(jf.t, call, "arguments")).map((a) => exprType(jf, a));

export const receiverOf = (q: Val, self: JType | null, T: JType): Recv => {
    if (self) return { kind: "self", view: self };
    return q.k === "type" ? { kind: "type" } : { kind: "expr", type: T };
};

/** `X.super.m()` searches interface X itself, or the superclass of an outer class X. */
const superTarget = (q: Val): JType | Lib | null => {
    if (q.k !== "type" || q.res.k !== "type") return null;
    const X = q.res.t;
    return isIface(X) ? X : superclassOf(X);
};

export const callOf: (jf: JFile, nameNode: number) => JMethod | null = perKey(null, (jf, nameNode) => {
    const t = jf.t;
    const call = t.parent[nameNode];
    const name = textOf(t, nameNode);
    const k = argCount(t, call);
    const args = argsOf(jf, call);
    const obj = child(t, call, "object");
    const sup = namedChildren(t, call).find((c) => t.type[c] === "super" && t.field[c] !== "object");
    if (sup !== undefined) {
        const target = superTarget(exprVal(jf, obj));
        return target ? pick(jf, nameNode, target, methodsOf(target, name), k, { kind: "self", view: null }, args) : null;
    }
    if (obj < 0) return unqualified(jf, nameNode, name, k, args);
    const q = t.type[obj] === "super" ? superVal(jf, obj) : exprVal(jf, obj);
    const T = typeOf(q);
    if (!T) return null;
    const self = selfOf(jf, obj);
    return pick(jf, nameNode, T, methodsOf(T, name), k, receiverOf(q, self, T), args);
});
