import { firstResult } from "../../core/lists.ts";
import { ancestors, childOfType, closest, hasToken, namedChildren, textOf, type Flat } from "../../engine/syntax.ts";
import { CLASS_LIKE, classParams, initOf, modifiersOf, nameOf, seesParams } from "./nodes.ts";
import { paramsOf } from "./outline.ts";

const declNames = (t: Flat, v: number): string[] => {
    if (t.type[v] === "multi_variable_declaration") return namedChildren(t, v).flatMap((c) => declNames(t, c));
    const id = t.type[v] === "variable_declaration" ? childOfType(t, v, "identifier") : -1;
    return id >= 0 ? [nameOf(t, id)] : [];
};

const firstName = (t: Flat, x: number): string[] => {
    const id = namedChildren(t, x).find((i) => t.type[i] === "identifier");
    return id === undefined ? [] : [nameOf(t, id)];
};

type ScopeNames = (t: Flat, x: number, n: number) => string[];

const LOCAL_TYPES: ReadonlySet<string> = new Set(["function_declaration", "class_declaration", "object_declaration"]);

const statementNames: ScopeNames = (t, x) =>
    namedChildren(t, x).flatMap((c) => {
        if (t.type[c] === "property_declaration") return namedChildren(t, c).flatMap((v) => declNames(t, v));
        return LOCAL_TYPES.has(t.type[c]) ? firstName(t, c) : [];
    });

const lambdaNames: ScopeNames = (t, x) => {
    const lp = childOfType(t, x, "lambda_parameters");
    return lp >= 0 ? namedChildren(t, lp).flatMap((v) => declNames(t, v)) : ["it"];
};

const paramNames: ScopeNames = (t, x) => paramsOf(t, childOfType(t, x, "function_value_parameters")).map((p) => p.name);

const getterNames: ScopeNames = () => ["field"];
const setterNames: ScopeNames = (t, x) => {
    const id = firstName(t, x);
    return [...(id.length > 0 ? id : ["value"]), "field"];
};

const caughtNames: ScopeNames = (t, x) => {
    const id = childOfType(t, x, "identifier");
    return id >= 0 ? [nameOf(t, id)] : [];
};

const subjectNames: ScopeNames = (t, x) => {
    const subj = childOfType(t, x, "when_subject");
    const v = subj >= 0 ? childOfType(t, subj, "variable_declaration") : -1;
    return v >= 0 ? declNames(t, v) : [];
};

const ctorNames: ScopeNames = (t, x, n) => (seesParams(t, x, n) ? classParams(t, x).map((p) => nameOf(t, childOfType(t, p, "identifier"))) : []);

/** A switch: as a `lookup` table, `localNames` at every identifier of the corpus's Kotlin files took 21 to 26% longer. */
const scopeNames: ScopeNames = (t, x, n) => {
    switch (t.type[x]) {
        case "block":
        case "function_body":
        case "anonymous_initializer":
            return statementNames(t, x, n);
        case "lambda_literal":
            return [...statementNames(t, x, n), ...lambdaNames(t, x, n)];
        case "function_declaration":
        case "anonymous_function":
        case "secondary_constructor":
            return paramNames(t, x, n);
        case "getter":
            return getterNames(t, x, n);
        case "setter":
            return setterNames(t, x, n);
        case "for_statement":
            return namedChildren(t, x).flatMap((v) => declNames(t, v));
        case "catch_block":
            return caughtNames(t, x, n);
        case "when_expression":
            return subjectNames(t, x, n);
        case "class_declaration":
            return ctorNames(t, x, n);
    }
    return [];
};

/** The names declared in the code around a node (parameters, locals, local functions and classes), from every function and lambda around it. */
export const localNames = (t: Flat, n: number): Set<string> => new Set(ancestors(t, n).flatMap((x) => scopeNames(t, x, n)));

/** "other" for a local it can't type: a vararg, a destructured value, a lambda's parameter, a local function. */
type Local = { type: number; init: number; mutable: boolean } | "other";

const BLOCKS: ReadonlySet<string> = new Set(["block", "function_body", "lambda_literal"]);
const PARAM_OWNERS: ReadonlySet<string> = new Set(["function_declaration", "anonymous_function", "secondary_constructor"]);
const TEXT_SCOPES: ReadonlySet<string> = new Set(["for_statement", "catch_block", "when_expression", "setter"]);

const userType = (t: Flat, x: number): number => namedChildren(t, x).find((y) => t.type[y] === "user_type" || t.type[y] === "nullable_type") ?? -1;

/** A vararg parameter is an array of its written type. */
const ctorParamLocal = (t: Flat, cls: number, name: string): Local | undefined => {
    const p = classParams(t, cls).find((q) => nameOf(t, childOfType(t, q, "identifier")) === name);
    if (p === undefined) return undefined;
    return modifiersOf(t, p).has("vararg") ? "other" : { type: userType(t, p), init: -1, mutable: false };
};

const propertyLocal = (t: Flat, c: number, name: string): Local | undefined => {
    const v = childOfType(t, c, "variable_declaration");
    if (v >= 0 && nameOf(t, childOfType(t, v, "identifier")) === name) return childOfType(t, c, "property_delegate") >= 0 ? "other" : { type: userType(t, v), init: initOf(t, c), mutable: hasToken(t, c, "var") };
    const mv = childOfType(t, c, "multi_variable_declaration");
    return mv >= 0 && namedChildren(t, mv).some((v2) => nameOf(t, childOfType(t, v2, "identifier")) === name) ? "other" : undefined;
};

const statementLocal = (t: Flat, c: number, name: string): Local | undefined => {
    if (t.type[c] === "property_declaration") return propertyLocal(t, c, name);
    return LOCAL_TYPES.has(t.type[c]) && namedChildren(t, c).some((i) => t.type[i] === "identifier" && t.field[i] !== "" && nameOf(t, i) === name) ? "other" : undefined;
};

const lambdaBinds = (t: Flat, x: number, name: string): boolean => {
    const lp = childOfType(t, x, "lambda_parameters");
    return lp >= 0 ? textOf(t, lp).split(/[\s,():]+/).includes(name) : name === "it";
};

/** What a scope that isn't a class declares of the name before `below`, its child toward the name. */
const scopeLocal = (t: Flat, x: number, below: number, name: string): Local | undefined => {
    const ty = t.type[x];
    // A local is seen from the statement after it.
    const statement = BLOCKS.has(ty)
        ? firstResult(
              namedChildren(t, x).filter((c) => t.start[c] < t.start[below]),
              (c) => statementLocal(t, c, name)
          )
        : undefined;
    if (statement) return statement;
    if (ty === "lambda_literal" && lambdaBinds(t, x, name)) return "other";
    const p = PARAM_OWNERS.has(ty) ? paramsOf(t, childOfType(t, x, "function_value_parameters")).find((q) => q.name === name) : undefined;
    if (p) return p.vararg ? "other" : { type: p.type, init: -1, mutable: false };
    if ((ty === "getter" || ty === "setter") && name === "field") return "other";
    const written = TEXT_SCOPES.has(ty) && textOf(t, x).slice(0, Math.max(0, t.start[below] - t.start[x])).match(new RegExp(`(^|[^\\w$])${name.replace(/[$]/g, "\\$")}([^\\w$]|$)`));
    return written ? "other" : undefined;
};

/** The local declaration a name at a node is, or null when it's no local. */
export const localDecl = (t: Flat, n: number, name: string): Local | null => {
    const up = (x: number, below: number): Local | null => {
        if (x < 0) return null;
        const ty = t.type[x];
        if (ty !== "source_file" && !CLASS_LIKE.has(ty)) return scopeLocal(t, x, below, name) ?? up(t.parent[x], x);
        if (ty !== "class_declaration") return null;
        return (seesParams(t, x, n) ? ctorParamLocal(t, x, name) : undefined) ?? up(t.parent[x], x);
    };
    return up(t.parent[n], n);
};

export const typeParamsAround = (t: Flat, n: number): Set<string> =>
    new Set(
        ancestors(t, n).flatMap((x) => {
            const tp = childOfType(t, x, "type_parameters");
            return tp >= 0 ? namedChildren(t, tp).filter((p) => t.type[p] === "type_parameter").map((p) => nameOf(t, childOfType(t, p, "identifier"))) : [];
        })
    );

export const localClassifier = (t: Flat, n: number, name: string): boolean =>
    closest(
        t,
        t.parent[n],
        (x) =>
            BLOCKS.has(t.type[x]) &&
            namedChildren(t, x).some((c) => {
                const ty = t.type[c];
                return ((ty === "class_declaration" || ty === "object_declaration") && nameOf(t, childOfType(t, c, "identifier")) === name) || (ty === "type_alias" && namedChildren(t, c).some((i) => t.field[i] === "type" && nameOf(t, i) === name));
            })
    ) >= 0;
