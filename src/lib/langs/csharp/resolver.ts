/**
 * The C# spec's rules (chapters 7, 12.5, 12.6 and 12.8), where the files read prove them for code that compiles. What
 * they can't prove names nothing, and so does a site inside `#if`, in a file its project may not compile
 * (`msbuild.ts`), or in a file tree-sitter may have read otherwise than the compiler (`doubtOf`).
 */

import type { RulesSite } from "../../engine/rule-table.ts";
import { lookup } from "../../core/maps.ts";
import { child, closest, textOf, type Flat } from "../../engine/syntax.ts";
import { named, type Named, type Resolver } from "../../engine/pack.ts";
import { argTypes, baseOf, callOf, meaningOf, reach, valueOf } from "./expressions.ts";
import { openOf, readFiles, type CFile, type CMember, type CType } from "./files.ts";
import { memberLookup, soleMember, typesAround, type Via } from "./members.ts";
import { compiled } from "./msbuild.ts";
import { argumentList, arityOf, bare, conditional, dotted, genericOf, hasModifier, holdsDirective } from "./nodes.ts";
import { constructorOf, type CtorVia } from "./overloads.ts";
import { creationOf, primaryBase } from "./rules.ts";
import { KEYWORD_TYPES } from "./static-types.ts";
import { asType, typeAt, type TypeRes } from "./type-names.ts";

const typeLink = (r: TypeRes): Named => (r.k === "type" ? named(r.t.unit, "type") : []);

const memberLink = (m: CMember | undefined, arity: number): Named => {
    if (!m) return [];
    if (m.kind === "type") return m.arity === arity ? named(m.nested?.unit, "type") : [];
    return m.kind === "property" && !m.implicit ? named(m.unit, "value") : [];
};

const ctorLink = (cf: CFile, n: number, T: CType, list: number, via: CtorVia): Named => {
    if (openOf(T) || T.kind === "interface" || T.kind === "enum" || T.kind === "delegate" || !T.unit || holdsDirective(cf.t, list)) return [];
    const u = constructorOf(cf, n, T, argTypes(cf, list), via);
    return named(u, "call", T.unit);
};

const creationLinks = (cf: CFile, n: number, type: number, list: number, via: CtorVia): Named => {
    const r = typeAt(cf, type);
    return r.k === "type" ? [...typeLink(r), ...ctorLink(cf, n, r.t, list, via)] : [];
};

const typeOfReceiver = (cf: CFile, recv: number): { T: CType; via: Via } | null => {
    const t = cf.t;
    if (t.type[recv] === "base") {
        const B = baseOf(cf, recv);
        return B ? { T: B, via: "self" } : null;
    }
    if (t.type[recv] === "object_creation_expression") {
        const T = asType(typeAt(cf, child(t, recv, "type")));
        return T ? { T, via: "value" } : null;
    }
    return reach(valueOf(cf, recv));
};

const RETURNS_TO: ReadonlySet<string> = new Set(["method_declaration", "local_function_statement", "lambda_expression", "anonymous_method_expression", "accessor_declaration", "property_declaration", "constructor_declaration"]);

const destination = (t: Flat, creation: number): number => {
    const p = t.parent[creation];
    const to = t.type[p] === "arrow_expression_clause" ? t.parent[p] : p;
    if (t.type[to] !== "return_statement") return to;
    return closest(t, t.parent[to], (x) => x <= 0 || RETURNS_TO.has(t.type[x]));
};

const assignedType = (cf: CFile, creation: number, assignment: number): CType | null => {
    const t = cf.t;
    if (t.field[creation] !== "right" || t.type[t.parent[assignment]] !== "expression_statement" || t.type[child(t, assignment, "operator")] !== "=") return null;
    const v = valueOf(cf, child(t, assignment, "left"));
    return v.k === "value" && v.type.k === "type" && !v.type.args ? v.type.t : null;
};

type TargetRule = (cf: CFile, creation: number, to: number) => CType | null;

/** A function's written result type, unless it is async: then `new(…)` makes the task's. */
const resultType =
    (field: string): TargetRule =>
    (cf, _, to) =>
        hasModifier(cf.t, to, "async") ? null : asType(typeAt(cf, child(cf.t, to, field)));

const TARGET_OF = lookup<TargetRule>({
    variable_declarator: (cf, _, to) => asType(typeAt(cf, child(cf.t, cf.t.parent[to], "type"))),
    property_declaration: (cf, _, to) => asType(typeAt(cf, child(cf.t, to, "type"))),
    method_declaration: resultType("returns"),
    local_function_statement: resultType("type"),
    assignment_expression: assignedType,
});

/**
 * The type `new(…)` makes, where the code writes it for sure: an explicitly typed variable, field or property it
 * initialises, the method or local function (not async) it is returned from, a variable it is assigned to in a
 * statement of its own. Never in an object or collection initializer, whose names are members of what is made.
 */
const targetType = (cf: CFile, creation: number): CType | null => {
    const p = destination(cf.t, creation);
    return TARGET_OF(cf.t.type[p])?.(cf, creation, p) ?? null;
};

const pastNullable = (t: Flat, x: number): number => (x >= 0 && t.type[x] === "nullable_type" ? pastNullable(t, child(t, x, "type")) : x);

type NameRule = (cf: CFile, type: number, name: string) => boolean;

const endsOther: NameRule = (cf, x, name) => dotted(cf.t, x).pop() !== name;
const unnamed: NameRule = () => true;

const OTHER_NAME = lookup<NameRule>({
    predefined_type: (cf, x, name) => KEYWORD_TYPES.get(textOf(cf.t, x))?.net !== name,
    generic_name: endsOther,
    qualified_name: endsOther,
    identifier: (cf, x, name) => {
        const r = typeAt(cf, x);
        return r.k === "type" && r.t.name !== name;
    },
    array_type: unnamed,
    tuple_type: unnamed,
});

/**
 * Whether a member's type surely has another name than the member's: then `Name.X` reads the member, never a type of
 * that name (`Color Color`, C# spec 12.8.7.2). A keyword names its type (`string String`); a generic or qualified name
 * ends in its type's own name; a lone name another type's only if a type read, else it may be an alias, a global one
 * unread.
 */
const otherName = (m: CMember, name: string): boolean => {
    const x = pastNullable(m.owner.file.t, m.type);
    return x >= 0 && (OTHER_NAME(m.owner.file.t.type[x])?.(m.owner.file, x, name) ?? false);
};

/** Whether a node sits in a constant pattern (`x is Foo.Bar`, `case Foo:`), which C# may read as a type first. */
const inConstantPattern = (t: Flat, n: number): boolean => {
    const x = closest(t, t.parent[n], (y) => t.type[y] === "constant_pattern" || t.type[y] === "switch_section" || t.type[y].endsWith("_statement"));
    return x >= 0 && t.type[x] === "constant_pattern";
};

/** A constant pattern reads as a type where it can (C# spec 11.2.3): there, only a type no local or member's name hides. */
const resolveSite = (cf: CFile, s: RulesSite): Named => {
    const t = cf.t;
    const n = s.node;
    if (cf.doubt || conditional(t, n) || !cf.program.compiled(cf.path)) return [];
    if (!inConstantPattern(t, n)) return resolveNamed(cf, s);
    const hidden = s.ref === "call" || (s.shape === "member" && typeOfReceiver(cf, s.receiver)?.via !== "type") || (s.shape === "bare" && s.ref === "value" && meaningOf(cf, n, s.name).k !== "type");
    return hidden ? [] : resolveNamed(cf, s).filter((x) => x.ref === "type");
};

const resolveNamed = (cf: CFile, s: RulesSite): Named => {
    const t = cf.t;
    const n = s.node;
    const ty = t.type[n];
    // `this(…)` and `base(…)`.
    if (ty === "this" || ty === "base") {
        const target = ty === "base" ? baseOf(cf, n) : typesAround(cf, n)[0];
        return target ? ctorLink(cf, n, target, argumentList(t, t.parent[n]), ty) : [];
    }
    // `Foo x = new(…)`.
    if (ty === "new") {
        const T = targetType(cf, t.parent[n]);
        return T ? ctorLink(cf, n, T, argumentList(t, t.parent[n]), "new") : [];
    }
    const e = genericOf(t, n);
    // `new Foo(…)`, and a primary constructor's base type `class C(int x) : B(x)`.
    const creation = creationOf(t, n);
    if (creation >= 0) return creationLinks(cf, n, child(t, creation, "type"), argumentList(t, creation), "new");
    const base = primaryBase(t, n);
    if (base >= 0) return creationLinks(cf, n, t.type[t.parent[e]] === "qualified_name" ? t.parent[e] : e, base, "base");
    if (s.ref === "call") return named(callOf(cf, n)?.unit, "call");
    if (s.shape === "member") {
        const r = typeOfReceiver(cf, s.receiver);
        return r ? memberLink(soleMember(memberLookup(r.T, s.name, cf, n, r.via)), arityOf(t, e)) : [];
    }
    if (s.shape === "path") return typeLink(typeAt(cf, t.parent[e]));
    if (s.ref === "type") return typeLink(typeAt(cf, e));
    // A name standing for a value: a member of a type around, else a type; a generic one a type only where no member takes the name (a method group `M<int>`).
    const m = meaningOf(cf, n, s.name);
    if (m.k === "type") return e !== n ? typeLink(typeAt(cf, e)) : typeLink(m.res);
    if (m.k !== "member" || e !== n) return [];
    const x = soleMember(m.found);
    // `Color.Red` where a property `Color` is of type Color: before `.`, the name may mean the type.
    const before = t.type[t.parent[n]] === "member_access_expression" && t.field[n] === "expression";
    if (before && x && x.kind !== "type" && !otherName(x, s.name)) return [];
    return memberLink(x, 0);
};

const program: Resolver["program"] = (files, ctx) => {
    const cfileOf = readFiles(files, (path) => compiled(path, ctx));
    // A site reaches only a unit of its name (`@x` is `x`); `this(…)`, `base(…)` and `new(…)` a constructor.
    const names = new Set(["this", "base", "new", ...files.flatMap((f) => f.units.map((u) => bare(u.name)))]);
    return (f, s) => {
        const name = bare(s.name);
        return names.has(name) ? resolveSite(cfileOf(f), name === s.name ? s : { ...s, name }) : [];
    };
};

export const CSHARP_RESOLVER: Resolver = { program };
