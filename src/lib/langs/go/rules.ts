import type { Emit, Role, RulesImport, RuleTable } from "../../engine/rule-table.ts";
import { child, children, hasToken, namedChildren, nodesWhere, textOf, type Flat } from "../../engine/syntax.ts";
import { perTree } from "../../core/memo.ts";
import { cardNameOf } from "../../engine/naming.ts";
import { GO } from "./index.ts";
import { receiverType, typeNameText } from "./nodes.ts";

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The names an import path's package may go by when no alias is given: `yaml.v3` is yaml, `go-isatty` is isatty, `v2` is its parent. */
const packageNames = (path: string): string[] => {
    const segs = path.split("/");
    const tail = segs[segs.length - 1];
    const last = /^v[0-9]+$/.test(tail) && segs.length > 1 ? segs[segs.length - 2] : tail;
    const out = new Set<string>([last, last.split(".")[0], last.replace(/^go[-_]/, ""), last.replace(/[-_.]go$/, ""), last.replace(/[-.]/g, ""), last.replace(/[-.]/g, "_")]);
    return [...out].filter((n) => IDENT.test(n));
};

const importsAt = (t: Flat, n: number): RulesImport[] => {
    const pathNode = child(t, n, "path");
    const spec = textOf(t, pathNode).replace(/^["`]|["`]$/g, "");
    const name = child(t, n, "name");
    // Unaliased, the package's own name binds, which only its files tell: these are guesses for them to confirm.
    if (name < 0) return packageNames(spec).map((local) => ({ local, spec, level: 0, name: null, node: -1, bind: pathNode, stmt: n, implicit: true }));
    if (t.type[name] === "blank_identifier") return [];
    return [t.type[name] === "dot" ? { local: "", spec, level: 0, name: "*", node: -1, bind: -1, stmt: n } : { local: textOf(t, name), spec, level: 0, name: null, node: -1, bind: name, stmt: n }];
};

const importsOf = (t: Flat): RulesImport[] => nodesWhere(t, (n) => t.type[n] === "import_spec").flatMap((n) => importsAt(t, n));

const imports = perTree(importsOf);

const idsOf = (t: Flat, list: number): number[] => {
    if (list < 0) return [];
    return t.type[list] === "identifier" ? [list] : namedChildren(t, list).filter((c) => t.type[c] === "identifier");
};

/** What the ith of `count` names declared together is set to: its own value, or the ith result of the one call. */
const initOf = (values: readonly number[], count: number, i: number): { init?: number; initResult?: number } => {
    if (values.length === count) return { init: values[i] };
    return values.length === 1 ? { init: values[0], initResult: i } : {};
};

const params = (t: Flat, list: number, emit: Emit) =>
    namedChildren(t, list).forEach((p) => {
        const typed = t.type[p] === "parameter_declaration";
        if (!typed && t.type[p] !== "variadic_parameter_declaration") return;
        const type = child(t, p, "type");
        children(t, p)
            .filter((c) => t.field[c] === "name" && t.type[c] === "identifier")
            .forEach((c) => emit(c, "param", typed ? { typeNode: type } : {}));
    });

const typeArgumentNames = (t: Flat, generic: number): number[] =>
    namedChildren(t, child(t, generic, "type_arguments")).flatMap((arg) => {
        const id = t.type[arg] === "type_elem" ? namedChildren(t, arg)[0] : arg;
        return id !== undefined && t.type[id] === "type_identifier" ? [id] : [];
    });

const unwrapReceiver = (t: Flat, x: number): number => (x >= 0 && (t.type[x] === "pointer_type" || t.type[x] === "parenthesized_type") ? unwrapReceiver(t, namedChildren(t, x)[0] ?? -1) : x);

const shortVars = (t: Flat, left: number, right: number, from: number, emit: Emit) => {
    const names = idsOf(t, left);
    const values = right < 0 || t.type[right] === "expression_list" ? namedChildren(t, right) : [right];
    names.forEach((id, i) => emit(id, "local", { ...initOf(values, names.length, i), from }));
};

const binds = (t: Flat, n: number, emit: Emit) => {
    switch (t.type[n]) {
        case "function_declaration":
            emit(child(t, n, "name"), "def", { unitNode: n });
            params(t, child(t, n, "parameters"), emit);
            params(t, child(t, n, "result"), emit);
            return;
        case "method_declaration": {
            params(t, child(t, n, "receiver"), emit);
            // `func (l *List[T]) Each(v T)`: the receiver's type arguments declare the method's type parameters.
            const recv = unwrapReceiver(t, receiverType(t, n));
            if (recv >= 0 && t.type[recv] === "generic_type") typeArgumentNames(t, recv).forEach((id) => emit(id, "param"));
            params(t, child(t, n, "parameters"), emit);
            params(t, child(t, n, "result"), emit);
            return;
        }
        case "func_literal":
            params(t, child(t, n, "parameters"), emit);
            params(t, child(t, n, "result"), emit);
            return;
        case "type_parameter_declaration":
            namedChildren(t, n)
                .filter((c) => t.field[c] === "name" || t.type[c] === "identifier")
                .forEach((c) => emit(c, "param"));
            return;
        case "type_spec":
        case "type_alias":
            emit(child(t, n, "name"), "type", { unitNode: n });
            return;
        // A local is seen from the end of its statement on: before it, and in its own value, the name means the one outside.
        case "var_spec":
        case "const_spec": {
            const names = children(t, n).filter((c) => t.field[c] === "name");
            const type = child(t, n, "type");
            const value = child(t, n, "value");
            const values = value < 0 ? [] : namedChildren(t, value);
            names.forEach((id, i) => emit(id, "local", { typeNode: type, from: t.end[n], ...initOf(values, names.length, i) }));
            return;
        }
        case "short_var_declaration":
            shortVars(t, child(t, n, "left"), child(t, n, "right"), t.end[n], emit);
            return;
        case "range_clause":
        case "receive_statement":
            if (hasToken(t, n, ":=")) idsOf(t, child(t, n, "left")).forEach((id) => emit(id, "local", { from: t.end[n] }));
            return;
        case "type_switch_statement": {
            const value = child(t, n, "value");
            idsOf(t, child(t, n, "alias")).forEach((id) => emit(id, "local", value >= 0 ? { from: t.end[value] } : {}));
            return;
        }
    }
};

const role = (t: Flat, n: number): Role => {
    const p = t.parent[n];
    if (p < 0) return { kind: "bare", expr: n };
    const pt = t.type[p];
    const f = t.field[n];
    const ty = t.type[n];
    if (pt === "selector_expression" && f === "field") return { kind: "member", receiver: child(t, p, "operand"), expr: p };
    if (pt === "qualified_type" && f === "name") return { kind: "member", receiver: child(t, p, "package"), expr: p };
    if (ty === "field_identifier") return { kind: "skip" };
    // A struct literal's keys name fields, not package-level declarations.
    if (pt === "literal_element" && t.field[p] === "key") return { kind: "skip" };
    if (pt === "method_declaration" && f === "name") return { kind: "decl" };
    // A parameter's name declares it, in a function type or an interface's method too, where no scope binds it.
    if ((pt === "parameter_declaration" || pt === "variadic_parameter_declaration") && f === "name") return { kind: "decl" };
    if (pt === "package_clause") return { kind: "skip" };
    if (ty === "identifier" && textOf(t, n) === "_") return { kind: "skip" };
    return { kind: "bare", expr: n };
};

const isCallee = (t: Flat, e: number) => {
    const p = t.parent[e];
    return p >= 0 && t.type[p] === "call_expression" && t.field[e] === "function";
};

const TYPE_PARENTS = new Set(["pointer_type", "qualified_type", "slice_type", "array_type", "map_type", "channel_type", "generic_type", "type_arguments", "parameter_declaration", "field_declaration", "type_spec", "type_alias", "composite_literal", "var_spec", "type_case", "type_assertion_expression", "type_conversion_expression"]);
const isType = (t: Flat, n: number) => t.type[n] === "type_identifier" || (t.type[n] === "package_identifier" && t.type[t.parent[n]] === "qualified_type") || (TYPE_PARENTS.has(t.type[t.parent[n]]) && t.field[n] === "type");

const unit: RuleTable["unit"] = (t, capture, node) => {
    const ty = t.type[node];
    if (capture === "definition.function" && ty === "function_declaration") return { kind: "function", nameNode: child(t, node, "name"), outer: node };
    if (capture === "definition.method" && ty === "method_declaration") return { kind: "method", nameNode: child(t, node, "name"), outer: node };
    if (capture === "definition.type" && (ty === "type_spec" || ty === "type_alias")) {
        // A lone `type X ...` takes its `type` keyword and doc comment; one in a `type ( ... )` group starts at itself.
        const p = t.parent[node];
        const lone = p >= 0 && t.type[p] === "type_declaration" && namedChildren(t, p).filter((c) => t.type[c] === "type_spec" || t.type[c] === "type_alias").length === 1;
        return { kind: "type", nameNode: child(t, node, "name"), outer: lone ? p : node };
    }
    return null;
};

const FUNCTIONS: ReadonlySet<string> = new Set(["function_declaration", "method_declaration", "func_literal"]);
const BLOCKS: ReadonlySet<string> = new Set(["block", "if_statement", "for_statement", "expression_switch_statement", "type_switch_statement", "select_statement", "communication_case", "expression_case", "type_case", "default_case"]);

export const GO_RULES: RuleTable = {
    unit,
    cardName: (t, u) => {
        const owner = u.kind === "method" ? typeNameText(t, receiverType(t, u.node)) : undefined;
        return cardNameOf({ name: u.name, kind: u.kind, ...(owner ? { parent: owner } : {}) }, GO.naming);
    },
    scope: (t, n) => {
        const ty = t.type[n];
        if (FUNCTIONS.has(ty)) return "function";
        if (BLOCKS.has(ty)) return "block";
        // A generic type's parameters are its own.
        if ((ty === "type_spec" || ty === "type_alias") && child(t, n, "type_parameters") >= 0) return "block";
        return null;
    },
    binds,
    identifiers: new Set(["identifier", "type_identifier", "field_identifier", "package_identifier"]),
    role,
    isCallee,
    isType,
    imports,
};
