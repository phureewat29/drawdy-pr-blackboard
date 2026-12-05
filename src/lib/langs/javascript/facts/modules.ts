import { lookup } from "../../../core/maps.ts";
import { child, childOfType, hasToken, namedChildren, nodesWhere, textOf, type Flat } from "../../../engine/syntax.ts";
import type { ExportEntry, FileFacts, ImportEntry, Scope } from "./file-facts.ts";
import { assignmentIn, firstStringArgument, propName, stringValue, unwrap } from "./nodes.ts";
import { bindingOf, VALUE } from "./bindings.ts";

export type Modules = Pick<FileFacts, "imports" | "exports" | "specifiers" | "moduleExports">;

/** The module a `require('m')` call names, unless `require` is a local of that name. */
export const requireSpec = (t: Flat, expr: number, scope: Scope | null): string | null => {
    const n = unwrap(t, expr);
    if (t.type[n] !== "call_expression") return null;
    const fn = child(t, n, "function");
    if (t.type[fn] !== "identifier" || textOf(t, fn) !== "require") return null;
    if (scope && bindingOf(scope, "require", VALUE)) return null;
    return firstStringArgument(t, n);
};

/** The names a declaration exports from its binding pattern, `export const { a, b: c } = x` giving a and c. */
const declaredNames = (t: Flat, p: number): number[] => {
    if (p < 0) return [];
    if (t.type[p] === "identifier" || t.type[p] === "shorthand_property_identifier_pattern") return [p];
    return namedChildren(t, p)
        .filter((c) => t.type[c] !== "property_identifier" || t.field[c] !== "key")
        .flatMap((c) => declaredNames(t, t.type[c] === "pair_pattern" ? child(t, c, "value") : c));
};

/** `moduleExports` undefined: as it was. */
type StatementModules = { specs: string[]; imports: ImportEntry[]; exports: ExportEntry[]; moduleExports?: number };
const NOTHING: StatementModules = { specs: [], imports: [], exports: [] };

const CLAUSE_IMPORTS = lookup<(t: Flat, k: number, spec: string) => ImportEntry[]>({
    identifier: (t, k, spec) => [{ local: textOf(t, k), spec, imported: "default", node: k }],
    namespace_import: (t, k, spec) => {
        const id = childOfType(t, k, "identifier");
        return id >= 0 ? [{ local: textOf(t, id), spec, imported: "*", node: id }] : [];
    },
    named_imports: (t, k, spec) =>
        namedChildren(t, k)
            .filter((sp) => t.type[sp] === "import_specifier")
            .map((sp) => {
                const nm = child(t, sp, "name");
                const alias = child(t, sp, "alias");
                return { local: textOf(t, alias >= 0 ? alias : nm), spec, imported: propName(t, nm), node: nm };
            }),
});

/** `import x = require('m')`. */
const requireImport = (t: Flat, req: number): StatementModules => {
    const spec = stringValue(t, child(t, req, "source"));
    const id = childOfType(t, req, "identifier");
    if (spec === null) return NOTHING;
    return { specs: [spec], imports: id >= 0 ? [{ local: textOf(t, id), spec, imported: "=", node: id }] : [], exports: [] };
};

const importStatement = (t: Flat, s: number): StatementModules => {
    const req = childOfType(t, s, "import_require_clause");
    if (req >= 0) return requireImport(t, req);
    const spec = stringValue(t, child(t, s, "source"));
    if (spec === null) return NOTHING;
    return { specs: [spec], imports: namedChildren(t, childOfType(t, s, "import_clause")).flatMap((k) => CLAUSE_IMPORTS(t.type[k])?.(t, k, spec) ?? []), exports: [] };
};

const declarationExports = (t: Flat, decl: number, isDefault: boolean): ExportEntry[] => {
    const d = t.type[decl] === "ambient_declaration" ? (namedChildren(t, decl)[0] ?? decl) : decl;
    if (t.type[d] === "lexical_declaration" || t.type[d] === "variable_declaration") {
        return namedChildren(t, d)
            .filter((vd) => t.type[vd] === "variable_declarator")
            .flatMap((vd) => declaredNames(t, child(t, vd, "name")).map((nm): ExportEntry => ({ kind: "local", name: textOf(t, nm), local: textOf(t, nm), nameNode: nm })));
    }
    const nm = child(t, d, "name");
    if (nm < 0) return isDefault ? [{ kind: "expr", name: "default", value: d }] : [];
    return [{ kind: "local", name: isDefault ? "default" : propName(t, nm), local: propName(t, nm), nameNode: nm }];
};

const clauseExports = (t: Flat, clause: number, spec: string | null): ExportEntry[] =>
    namedChildren(t, clause)
        .filter((sp) => t.type[sp] === "export_specifier")
        .map((sp): ExportEntry => {
            const nm = child(t, sp, "name");
            const alias = child(t, sp, "alias");
            const name = propName(t, alias >= 0 ? alias : nm);
            return spec !== null ? { kind: "reexport", name, spec, imported: propName(t, nm), nameNode: nm } : { kind: "local", name, local: propName(t, nm), nameNode: nm };
        });

const exportStatement = (t: Flat, s: number): StatementModules => {
    const spec = stringValue(t, child(t, s, "source"));
    const specs = spec !== null ? [spec] : [];
    const decl = child(t, s, "declaration");
    if (decl >= 0) return { specs, imports: [], exports: declarationExports(t, decl, hasToken(t, s, "default")) };
    const value = child(t, s, "value");
    if (value >= 0) return { specs, imports: [], exports: [{ kind: "expr", name: "default", value }] };
    const clause = childOfType(t, s, "export_clause");
    if (clause >= 0) return { specs, imports: [], exports: clauseExports(t, clause, spec) };
    if (spec === null) {
        // `export = x`
        const e = hasToken(t, s, "=") ? namedChildren(t, s).find((c) => t.type[c] !== "decorator") : undefined;
        return e !== undefined ? { ...NOTHING, moduleExports: e } : NOTHING;
    }
    const namespace = childOfType(t, s, "namespace_export");
    const id = namedChildren(t, namespace)[0];
    return { specs, imports: [], exports: [namespace >= 0 ? { kind: "namespace", name: id !== undefined ? propName(t, id) : "*", spec } : { kind: "star", spec }] };
};

/** `module.exports = x` and `exports.a = x`. */
const commonJsExport = (t: Flat, s: number): StatementModules => {
    const e = assignmentIn(t, s);
    if (e < 0) return NOTHING;
    const lhs = textOf(t, child(t, e, "left"));
    const rhs = child(t, e, "right");
    if (lhs === "module.exports") return { ...NOTHING, moduleExports: rhs };
    const m = /^(?:module\.)?exports\.([A-Za-z_$][\w$]*)$/.exec(lhs);
    return m ? { ...NOTHING, exports: [{ kind: "expr", name: m[1], value: rhs }] } : NOTHING;
};

/** What a top-level statement adds; `exportsFrom`, for a component, the statements whose exports count (its outer block's): its code is never CommonJS. */
const statementModules = (t: Flat, s: number, exportsFrom?: (statement: number) => boolean): StatementModules => STATEMENTS(t.type[s])?.(t, s, exportsFrom) ?? NOTHING;

const STATEMENTS = lookup<(t: Flat, s: number, exportsFrom?: (statement: number) => boolean) => StatementModules>({
    import_statement: importStatement,
    export_statement: (t, s, exportsFrom) => (!exportsFrom || exportsFrom(s) ? exportStatement(t, s) : NOTHING),
    expression_statement: (t, s, exportsFrom) => (exportsFrom ? NOTHING : commonJsExport(t, s)),
});

const isModuleCall = (t: Flat, n: number): boolean => {
    if (t.type[n] !== "call_expression") return false;
    const fn = child(t, n, "function");
    return t.type[fn] === "import" || (t.type[fn] === "identifier" && textOf(t, fn) === "require");
};

const callSpecifiers = (t: Flat): string[] =>
    nodesWhere(t, (n) => isModuleCall(t, n)).flatMap((n) => {
        const spec = firstStringArgument(t, n);
        return spec === null ? [] : [spec];
    });

export const modulesOf = (t: Flat, exportsFrom?: (statement: number) => boolean): Modules => {
    const statements = namedChildren(t, 0).map((s) => statementModules(t, s, exportsFrom));
    return {
        imports: statements.flatMap((m) => m.imports),
        exports: statements.flatMap((m) => m.exports),
        specifiers: [...statements.flatMap((m) => m.specs), ...callSpecifiers(t)],
        moduleExports: statements.reduce((last, m) => m.moduleExports ?? last, -1),
    };
};
