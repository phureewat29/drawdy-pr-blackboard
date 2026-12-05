import type { Emit, Role, RulesImport, RuleTable } from "../../engine/rule-table.ts";
import { ancestorOfType, child, closest, namedChildren, nodesWhere, textOf, type Flat } from "../../engine/syntax.ts";
import { perTree } from "../../core/memo.ts";
import { cardNameOf } from "../../engine/naming.ts";
import { importList } from "./imports.ts";
import { PYTHON } from "./index.ts";
import { annotationName, classOfMethod, decorators, identifiersIn, inClassBody, isOverload, PATTERNS, targets } from "./nodes.ts";
import { firstPathChange } from "./sys-path.ts";
import { lookup } from "../../core/maps.ts";

const COMPREHENSIONS = new Set(["list_comprehension", "set_comprehension", "dictionary_comprehension", "generator_expression"]);

/** A class body runs in order: above the statement that binds a name, the name is the one outside. */
const seenInClassFrom = (t: Flat, n: number): number | undefined => {
    const p = t.parent[n];
    const stmt = p >= 0 && (t.type[p] === "decorated_definition" || t.type[p] === "expression_statement") ? p : n;
    return inClassBody(t, stmt) ? t.end[stmt] : undefined;
};

const PROPERTIES: ReadonlySet<string> = new Set(["property", "cached_property", "functools.cached_property"]);

type Param = { name: number; type: number };

const withDefault = (t: Flat, p: number): Param => ({ name: child(t, p, "name"), type: child(t, p, "type") });

const splat = (t: Flat, p: number): Param | null => {
    const id = namedChildren(t, p)[0];
    return id !== undefined ? { name: id, type: -1 } : null;
};

const PARAMS = lookup<(t: Flat, p: number) => Param | null>({
    identifier: (_, p) => ({ name: p, type: -1 }),
    default_parameter: withDefault,
    typed_default_parameter: withDefault,
    typed_parameter: (t, p) => {
        const id = namedChildren(t, p).find((c) => t.type[c] === "identifier" || t.type[c] === "list_splat_pattern" || t.type[c] === "dictionary_splat_pattern");
        if (id === undefined) return null;
        if (t.type[id] === "identifier") return { name: id, type: child(t, p, "type") };
        const name = namedChildren(t, id)[0] ?? -1;
        return name >= 0 ? { name, type: -1 } : null;
    },
    list_splat_pattern: splat,
    dictionary_splat_pattern: splat,
});

const paramsOf = (t: Flat, list: number): (Param & { p: number })[] =>
    namedChildren(t, list).flatMap((p) => {
        const x = PARAMS(t.type[p])?.(t, p);
        return x && x.name >= 0 ? [{ p, ...x }] : [];
    });

const importsOf = (t: Flat): RulesImport[] => {
    const found = importList(t);
    // An absolute import runs before the first `sys.path` change only at module level above it: a function can't run before it's defined.
    const first = firstPathChange(t);
    const runsAfter = (i: RulesImport) => first >= 0 && i.level === 0 && (t.start[i.stmt] > first || inFunction(t, i.stmt));
    return found.map((i) => (runsAfter(i) ? { ...i, unproven: true } : i));
};

const CALLABLES: ReadonlySet<string> = new Set(["function_definition", "lambda"]);

const inFunction = (t: Flat, n: number): boolean => ancestorOfType(t, n, CALLABLES) >= 0;

const imports = perTree(importsOf);

const binds = (t: Flat, n: number, emit: Emit) => {
    switch (t.type[n]) {
        case "function_definition": {
            emit(child(t, n, "name"), "def", { unitNode: n, from: seenInClassFrom(t, n) });
            const cls = classOfMethod(t, n);
            const decos = decorators(t, n);
            paramsOf(t, child(t, n, "parameters")).forEach(({ p, name, type }, i) => {
                if (i === 0 && cls >= 0 && !decos.includes("staticmethod") && t.type[p] === "identifier") emit(name, decos.includes("classmethod") ? "selfclass" : "self");
                else emit(name, "param", { typeNode: type });
            });
            return;
        }
        case "lambda":
            paramsOf(t, child(t, n, "parameters")).forEach(({ name }) => emit(name, "param"));
            return;
        case "class_definition":
            emit(child(t, n, "name"), "type", { unitNode: n, from: seenInClassFrom(t, n) });
            return;
        case "type_alias_statement":
            emit(aliasName(t, n), "type", { unitNode: n });
            return;
        case "assignment": {
            const left = child(t, n, "left");
            const ids = targets(t, left);
            const single = ids.length === 1 && ids[0] === left;
            // A module-level `X = ...` is a unit (`tags.scm`'s definition.constant): its binding names it.
            const atModule = t.parent[n] >= 0 && t.type[t.parent[n]] === "expression_statement" && t.parent[t.parent[n]] === 0;
            const from = seenInClassFrom(t, n);
            ids.forEach((id) => emit(id, "local", single ? { init: child(t, n, "right"), typeNode: child(t, n, "type"), ...(atModule ? { unitNode: n } : {}), from } : { from }));
            return;
        }
        case "augmented_assignment":
        case "for_statement":
        case "for_in_clause":
            targets(t, child(t, n, "left")).forEach((id) => emit(id, "local"));
            return;
        case "as_pattern": {
            const alias = child(t, n, "alias");
            targets(t, alias >= 0 && t.type[alias] === "as_pattern_target" ? alias : -1).forEach((id) => emit(id, "local"));
            if (alias >= 0 && t.type[alias] === "identifier") emit(alias, "local");
            return;
        }
        case "named_expression":
            emit(child(t, n, "name"), "local", { to: "function" });
            return;
        case "global_statement":
            identifiersIn(t, n).forEach((id) => emit(id, "global"));
            return;
        case "nonlocal_statement":
            identifiersIn(t, n).forEach((id) => emit(id, "nonlocal"));
            return;
        case "case_pattern":
            // `case x:` captures; `case Color.RED:` and `case Point(x=0):` bind nothing they name.
            namedChildren(t, n)
                .filter((c) => t.type[c] === "dotted_name")
                .flatMap((c) => {
                    const ids = namedChildren(t, c);
                    return ids.length === 1 && t.type[ids[0]] === "identifier" ? ids : [];
                })
                .forEach((id) => emit(id, "local"));
            return;
        // `def f[T, *Ts, **P]`, `class Box[T: int]`: PEP 695's type parameters, not `list[T]`'s arguments.
        case "type_parameter":
            if (t.field[n] === "type_parameters") namedChildren(t, n).flatMap((c) => typeParameterNames(t, c)).forEach((id) => emit(id, "param"));
            return;
    }
};

const aliasName = (t: Flat, n: number): number => namedChildren(t, child(t, n, "left"))[0] ?? -1;

const typeParameterNames = (t: Flat, n: number): number[] => {
    if (n < 0) return [];
    if (t.type[n] === "identifier") return [n];
    if (t.type[n] === "type" || t.type[n] === "splat_type" || t.type[n] === "constrained_type") return typeParameterNames(t, namedChildren(t, n)[0] ?? -1);
    return [];
};

const written = (t: Flat, n: number): boolean => {
    const x = closest(t, n, (y) => !(t.parent[y] >= 0 && PATTERNS.has(t.type[t.parent[y]])));
    const p = t.parent[x];
    if (p < 0) return false;
    if ((t.type[p] === "assignment" || t.type[p] === "augmented_assignment" || t.type[p] === "for_statement") && t.field[x] === "left") return true;
    return t.type[p] === "delete_statement";
};

/** An import's names make sites of their own. */
const NO_USE = new Set(["dotted_name", "relative_import", "aliased_import", "import_prefix", "global_statement", "nonlocal_statement"]);

const role = (t: Flat, n: number): Role => {
    if (t.type[n] === "string_content") return annotationName(t, n) ? { kind: "bare", expr: n } : { kind: "skip" };
    const p = t.parent[n];
    if (p < 0) return { kind: "bare", expr: n };
    const pt = t.type[p];
    const f = t.field[n];
    // `a.run = f` and `del a.run` write the attribute: no use of what it held.
    if (pt === "attribute" && f === "attribute") return written(t, p) ? { kind: "skip" } : { kind: "member", receiver: child(t, p, "object"), expr: p };
    if ((pt === "keyword_argument" && f === "name") || NO_USE.has(pt)) return { kind: "skip" };
    if ((pt === "function_definition" || pt === "class_definition") && f === "name") return { kind: "decl" };
    return { kind: "bare", expr: n };
};

const isCallee = (t: Flat, e: number) => {
    const p = t.parent[e];
    return p >= 0 && t.type[p] === "call" && t.field[e] === "function";
};

const TYPE_BOUNDS: ReadonlySet<string> = new Set(["type", "block", "call"]);

/** Picked by hand: a name nested deeper than this under its annotation's `type` reads as code. */
const TYPE_DEPTH = 8;

const isType = (t: Flat, n: number) => {
    const x = closest(t, t.parent[n], (y) => TYPE_BOUNDS.has(t.type[y]), TYPE_DEPTH);
    return x >= 0 && t.type[x] === "type";
};

const unit: RuleTable["unit"] = (t, capture, node) => {
    const outerOf = (n: number) => (t.parent[n] >= 0 && t.type[t.parent[n]] === "decorated_definition" ? t.parent[n] : n);
    if (capture === "definition.class" && t.type[node] === "class_definition") return { kind: "class", nameNode: child(t, node, "name"), outer: outerOf(node) };
    if (capture === "definition.function" && t.type[node] === "function_definition") return { kind: "function", nameNode: child(t, node, "name"), outer: outerOf(node) };
    if (capture !== "definition.constant" || t.type[node] !== "assignment") return null;
    const left = child(t, node, "left");
    return left >= 0 && t.type[left] === "identifier" ? { kind: "value", nameNode: left, outer: t.parent[node] } : null;
};

export const PYTHON_RULES: RuleTable = {
    unit,
    // `type X = ...` (PEP 695) declares a type, though `tags.scm` predates it.
    extraUnits: (t) => nodesWhere(t, (n) => t.type[n] === "type_alias_statement" && aliasName(t, n) >= 0).map((n) => ({ kind: "type", nameNode: aliasName(t, n), outer: n, node: n })),
    // An `@overload` signature joins the definitions after it; a property's setter and deleter join its getter.
    continues: (t, previous, node) => {
        if (t.type[previous] !== "function_definition" || t.type[node] !== "function_definition") return false;
        const name = textOf(t, child(t, node, "name"));
        return isOverload(t, previous) || decorators(t, node).some((d) => d === `${name}.setter` || d === `${name}.deleter`);
    },
    // A property reads as a value, so its card drops the `()`: `Dependant.is_gen_callable`.
    cardName: (t, u, parent) => {
        const name = cardNameOf({ name: u.name, kind: u.kind, ...(parent ? { parent: parent.name } : {}) }, PYTHON.naming);
        return u.kind === "method" && decorators(t, u.node).some((d) => PROPERTIES.has(d)) ? name.replace(/\(\)$/, "") : name;
    },
    scope: (t, n) => {
        const ty = t.type[n];
        if (ty === "function_definition" || ty === "lambda") return "function";
        if (ty === "class_definition") return "class";
        if (COMPREHENSIONS.has(ty) || (ty === "type_alias_statement" && child(t, n, "type_parameters") >= 0)) return "block";
        return null;
    },
    // A default value is read where the function is defined, and so is an annotation, but where the function declares type parameters (PEP 695), which annotations see.
    outside: (t, n) => {
        const f = t.field[n];
        const p = t.type[t.parent[n]];
        if ((p === "default_parameter" || p === "typed_default_parameter") && f === "value") return true;
        const annotation = ((p === "typed_parameter" || p === "typed_default_parameter") && f === "type") || (p === "function_definition" && f === "return_type");
        if (!annotation) return false;
        const fn = p === "function_definition" ? t.parent[n] : t.parent[t.parent[t.parent[n]]];
        return !(fn >= 0 && t.type[fn] === "function_definition" && child(t, fn, "type_parameters") >= 0);
    },
    binds,
    identifiers: new Set(["identifier", "string_content"]),
    role,
    isCallee,
    isType,
    imports,
    classOf: (t, n) => {
        if (t.type[n] !== "class_definition") return null;
        const sup = child(t, n, "superclasses");
        // `Base[T]` derives from Base; `object` adds nothing.
        const bases = sup >= 0 ? namedChildren(t, sup).filter((c) => t.type[c] !== "keyword_argument" && textOf(t, c) !== "object") : [];
        return { bases: bases.map((b) => (t.type[b] === "subscript" ? child(t, b, "value") : b)) };
    },
};
