import { lookup } from "../../core/maps.ts";
import { child, childOfType, namedChildren, textOf, type Flat } from "../../engine/syntax.ts";
import type { KFile, Verdict } from "./model.ts";
import { classParams, nameOf, seesParams, stripType, typeChild } from "./nodes.ts";
import { paramsOf } from "./outline.ts";
import type { Args, Overloads } from "./overloads.ts";

/** A null verdict is a local value of another type, whose `invoke` may have a contract. */
type Ask = { f: KFile; t: Flat; n: number; name: string; args: Args; ov: Pick<Overloads, "paramsFit"> };

/** `below`: the scope's child the call is in. */
type ScopeRead = (a: Ask, x: number, below: number) => (Verdict | null)[];

/** A function type's `invoke` judged by its parameters' types (a named argument fits none); null for another type. */
const valueVerdict = ({ f, t, args, ov }: Ask, type: number): Verdict | null => {
    const ft = type >= 0 ? stripType(t, type) : -1;
    if (ft < 0 || t.type[ft] !== "function_type") return null;
    const ps = namedChildren(t, childOfType(t, ft, "function_type_parameters")).map((p) => ({ name: "", node: p, type: t.type[p] === "parameter" ? typeChild(t, p) : p, def: false, vararg: false }));
    if (args.named.size > 0 || args.typeArgs >= 0) return "no";
    return ov.paramsFit(f, args, { f, params: ps, generic: false, inheritsDefaults: false });
};

/** A local extension needs a receiver around that it takes, so "maybe" at best. */
const funVerdict = ({ f, t, args, ov }: Ask, c: number): Verdict => {
    const tps = childOfType(t, c, "type_parameters");
    if (args.typeArgs >= 0 && args.typeArgs !== (tps >= 0 ? namedChildren(t, tps).length : 0)) return "no";
    const v = ov.paramsFit(f, args, { f, params: paramsOf(t, childOfType(t, c, "function_value_parameters")), generic: tps >= 0, inheritsDefaults: false });
    return v === "sure" && childOfType(t, c, "receiver_type") >= 0 ? "maybe" : v;
};

const variablesOf = (t: Flat, v: number): number[] => {
    if (t.type[v] === "variable_declaration") return [v];
    return t.type[v] === "multi_variable_declaration" ? namedChildren(t, v) : [];
};

const named = ({ t, name }: Ask, c: number): boolean => namedChildren(t, c).some((i) => t.type[i] === "identifier" && nameOf(t, i) === name);

/** A statement's verdicts by its type: a class's constructor may apply; an object's `invoke` may have a contract. */
const STATEMENT_VERDICTS = lookup<(a: Ask, c: number) => (Verdict | null)[]>({
    property_declaration: (a, c) => {
        const { t, name } = a;
        return [childOfType(t, c, "variable_declaration"), ...namedChildren(t, childOfType(t, c, "multi_variable_declaration"))].filter((v) => v >= 0 && nameOf(t, childOfType(t, v, "identifier")) === name).map((v) => valueVerdict(a, typeChild(t, v)));
    },
    function_declaration: (a, c) => (nameOf(a.t, child(a.t, c, "name")) === a.name ? [funVerdict(a, c)] : []),
    class_declaration: (a, c) => (named(a, c) ? ["maybe"] : []),
    object_declaration: (a, c) => (named(a, c) ? [null] : []),
});

const statementVerdicts = (a: Ask, c: number): (Verdict | null)[] => STATEMENT_VERDICTS(a.t.type[c])?.(a, c) ?? [];

const statementsBefore: ScopeRead = (a, x, below) =>
    namedChildren(a.t, x)
        .filter((c) => a.t.start[c] < a.t.start[below])
        .flatMap((c) => statementVerdicts(a, c));

const lambdaParams: ScopeRead = (a, x) => {
    const { t, name } = a;
    const lp = childOfType(t, x, "lambda_parameters");
    if (lp < 0) return name === "it" ? [null] : [];
    return namedChildren(t, lp)
        .filter((v) => textOf(t, v).split(/[\s,():]+/).includes(name))
        .map((v) => (t.type[v] === "variable_declaration" ? valueVerdict(a, typeChild(t, v)) : null));
};

/** A vararg is an array, whose `invoke` isn't known. */
const funParams: ScopeRead = (a, x) =>
    paramsOf(a.t, childOfType(a.t, x, "function_value_parameters"))
        .filter((p) => p.name === a.name)
        .map((p) => (p.vararg ? null : valueVerdict(a, p.type)));

const ctorParams: ScopeRead = (a, x) => {
    const { t, n, name } = a;
    if (!seesParams(t, x, n)) return [];
    return classParams(t, x)
        .filter((p) => nameOf(t, childOfType(t, p, "identifier")) === name)
        .map((p) => valueVerdict(a, typeChild(t, p)));
};

const variablesIn =
    (holder: (t: Flat, x: number) => number): ScopeRead =>
    (a, x) => {
        const { t, name } = a;
        return namedChildren(t, holder(t, x))
            .flatMap((v) => variablesOf(t, v))
            .filter((w) => nameOf(t, childOfType(t, w, "identifier")) === name)
            .map((w) => valueVerdict(a, typeChild(t, w)));
    };

/** A name bound to no function: a caught exception, a setter's value (named or `value`), a backing field. */
const caught: ScopeRead = ({ t, name }, x) => {
    const id = childOfType(t, x, "identifier");
    return id >= 0 && nameOf(t, id) === name ? [null] : [];
};
const setterNames: ScopeRead = ({ t, name }, x) => {
    const id = childOfType(t, x, "identifier");
    const value = id >= 0 ? nameOf(t, id) === name : name === "value";
    return value || name === "field" ? [null] : [];
};
const backingField: ScopeRead = ({ name }) => (name === "field" ? [null] : []);

const forVariables = variablesIn((_, x) => x);
const subjectVariables = variablesIn((t, x) => childOfType(t, x, "when_subject"));

/** A local class or object sees the locals around it too, after its own members, which aren't locals. A switch: as a `lookup` table, `localCall` over the corpus's 8,394 calls of a bare name took 20 to 29% longer. */
const scopeReads: ScopeRead = (a, x, below) => {
    switch (a.t.type[x]) {
        case "block":
        case "function_body":
        case "anonymous_initializer":
            return statementsBefore(a, x, below);
        case "lambda_literal":
            return [...statementsBefore(a, x, below), ...lambdaParams(a, x, below)];
        case "function_declaration":
        case "anonymous_function":
        case "secondary_constructor":
            return funParams(a, x, below);
        case "class_declaration":
            return ctorParams(a, x, below);
        case "for_statement":
            return forVariables(a, x, below);
        case "when_expression":
            return subjectVariables(a, x, below);
        case "catch_block":
            return caught(a, x, below);
        case "setter":
            return setterNames(a, x, below);
        case "getter":
            return backingField(a, x, below);
    }
    return [];
};

/**
 * How surely a bare call calls a local function (which can't have a contract) or a local value of a function type, the
 * innermost scope first; only declarations before the call count. Null when a local value of another type may be
 * invoked.
 */
export const localCall = (ov: Pick<Overloads, "paramsFit">, f: KFile, n: number, name: string, args: Args): Verdict | null => {
    const t = f.t;
    const a: Ask = { f, t, n, name, args, ov };
    const scope = (x: number, below: number): Verdict | null => {
        if (x < 0 || t.type[x] === "source_file") return "no";
        const vs = scopeReads(a, x, below);
        if (vs.includes(null)) return null;
        if (vs.includes("sure")) return "sure";
        const outer = scope(t.parent[x], x);
        return outer === "no" && vs.includes("maybe") ? "maybe" : outer;
    };
    return scope(t.parent[n], n);
};
