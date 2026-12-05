import { groupBy } from "../../../../vendor/es-toolkit.ts";
import { lookup, pushTo } from "../../../core/maps.ts";
import { child, childOfType, namedChildren, textOf, type Flat } from "../../../engine/syntax.ts";
import type { Unit } from "../../../engine/pack.ts";
import type { Binding, BindingKind, Scope } from "./file-facts.ts";
import { ANY, TYPE, VALUE } from "./bindings.ts";
import { annotatedType, propName } from "./nodes.ts";

export const variableKind = (t: Flat, keyword: number): BindingKind => {
    const k = t.type[keyword];
    return k === "var" || k === "let" ? k : "const";
};

type Named = { node: number; path: string[] };
type Names = (t: Flat, p: number, path: string[]) => Named[];

/** The names a binding pattern declares, each with its key path: `{ a: { b } }` gives b ["a", "b"]. */
const patternNames = (t: Flat, p: number, path: string[] = []): Named[] => PATTERNS(t.type[p])?.(t, p, path) ?? [];

const asIs: Names = (t, c, path) => patternNames(t, c, path);

const PROPERTIES = lookup<Names>({
    pair_pattern: (t, c, path) => patternNames(t, child(t, c, "value"), [...path, propName(t, child(t, c, "key"))]),
    object_assignment_pattern: (t, c, path) => patternNames(t, child(t, c, "left"), path),
    shorthand_property_identifier_pattern: asIs,
    rest_pattern: asIs,
});

const PATTERNS = lookup<Names>({
    identifier: (_, p, path) => [{ node: p, path }],
    shorthand_property_identifier_pattern: (t, p, path) => [{ node: p, path: [...path, textOf(t, p)] }],
    object_pattern: (t, p, path) => namedChildren(t, p).flatMap((c) => PROPERTIES(t.type[c])?.(t, c, path) ?? []),
    array_pattern: (t, p, path) => namedChildren(t, p).flatMap((c, i) => patternNames(t, c, [...path, String(i)])),
    assignment_pattern: (t, p, path) => patternNames(t, child(t, p, "left"), path),
    rest_pattern: (t, p, path) => patternNames(t, namedChildren(t, p)[0] ?? -1, [...path, "..."]),
});

/** A file's tree and units, and the scopes whose names stand for units: the module's and a component's inner block's. */
type Tops = { t: Flat; units: readonly Unit[]; module: Scope; inner: Scope | null };

export type Binder = ReturnType<typeof createBinder>;

export const createBinder = ({ t, units, module, inner }: Tops) => {
    const bindingOfName = new Map<number, Binding>();
    // A module-level name stands for the unit whose range holds it.
    const topUnits = groupBy(
        units.filter((u) => !u.parent),
        (u) => u.name
    );

    const declare = (scope: Scope, nameNode: number, kind: BindingKind, meaning: number, extra: Partial<Binding> = {}) => {
        const name = textOf(t, nameNode);
        const top = (scope === module || scope === inner) && kind !== "import";
        const unit = top ? (topUnits[name] ?? []).find((u) => t.start[nameNode] >= u.start && t.start[nameNode] < u.end) : undefined;
        const b: Binding = { name, meaning, kind, node: nameNode, init: -1, typeNode: -1, decl: -1, ...extra, ...(unit ? { unit } : {}) };
        pushTo(scope.bindings, name, b);
        bindingOfName.set(nameNode, b);
    };

    const declareName = (scope: Scope, decl: number, kind: BindingKind, meaning: number) => {
        const nm = child(t, decl, "name");
        if (nm >= 0) declare(scope, nm, kind, meaning, { decl });
    };

    /** A destructured name keeps the whole pattern's initializer and type, and its key path into them. */
    const declarePattern = (scope: Scope, p: number, kind: BindingKind, init: number, typeNode: number) => {
        const names = patternNames(t, p);
        const plain = names.length === 1 && names[0].node === p;
        names.forEach((n) => declare(scope, n.node, kind, VALUE, { init, typeNode, ...(plain ? {} : { path: n.path }), decl: p }));
    };

    const functionScopeOf = (s: Scope | null): Scope => {
        if (!s) return module;
        return s.kind === "function" || s.kind === "arrow" || s.kind === "module" ? s : functionScopeOf(s.parent);
    };

    const typeParams = (scope: Scope, n: number): Scope => {
        namedChildren(t, child(t, n, "type_parameters"))
            .map((p) => child(t, p, "name"))
            .filter((nm) => nm >= 0)
            .forEach((nm) => declare(scope, nm, "typeparam", TYPE));
        return scope;
    };

    const signature = (scope: Scope, fn: number): Scope => {
        typeParams(scope, fn);
        const single = child(t, fn, "parameter");
        if (single >= 0) declare(scope, single, "param", VALUE);
        namedChildren(t, child(t, fn, "parameters")).forEach((p) => parameter(scope, p));
        return scope;
    };

    /** A TypeScript parameter declares its pattern, `this` aside, with its default and type; any other is its own pattern. */
    const parameter = (scope: Scope, p: number) => {
        if (t.type[p] !== "required_parameter" && t.type[p] !== "optional_parameter") return declarePattern(scope, p, "param", -1, -1);
        const pattern = child(t, p, "pattern");
        if (pattern >= 0 && t.type[pattern] !== "this") declarePattern(scope, pattern, "param", child(t, p, "value"), annotatedType(t, p));
    };

    const variables = (scope: Scope, n: number) => {
        const kind = t.type[n] === "variable_declaration" ? "var" : variableKind(t, child(t, n, "kind"));
        const target = kind === "var" ? functionScopeOf(scope) : scope;
        namedChildren(t, n)
            .filter((d) => t.type[d] === "variable_declarator")
            .forEach((d) => declarePattern(target, child(t, d, "name"), kind, child(t, d, "value"), annotatedType(t, d)));
    };

    const imported = (nameNode: number, decl: number) => {
        if (nameNode >= 0) declare(module, nameNode, "import", ANY, { decl });
    };

    const importSpecifier = (sp: number) => {
        if (t.type[sp] !== "import_specifier") return;
        const alias = child(t, sp, "alias");
        const local = alias >= 0 ? alias : child(t, sp, "name");
        if (t.type[local] === "identifier") imported(local, sp);
    };

    const importClausePart = (k: number) => {
        switch (t.type[k]) {
            case "identifier":
                return imported(k, k);
            case "namespace_import":
                return imported(childOfType(t, k, "identifier"), k);
            case "named_imports":
                return namedChildren(t, k).forEach(importSpecifier);
        }
    };

    const imports = (stmt: number) => {
        namedChildren(t, stmt).forEach((c) => {
            if (t.type[c] === "import_require_clause") imported(childOfType(t, c, "identifier"), c);
            if (t.type[c] === "import_clause") namedChildren(t, c).forEach(importClausePart);
        });
    };

    return { bindingOfName, declare, declareName, declarePattern, functionScopeOf, typeParams, signature, variables, imports };
};
