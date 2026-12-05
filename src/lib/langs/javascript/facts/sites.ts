import { child, eachNode, lineOf, textOf, type Flat } from "../../../engine/syntax.ts";
import type { RefKind } from "../../../engine/pack.ts";
import type { ExportEntry, ImportEntry, Site } from "./file-facts.ts";
import { requireSpec, type Modules } from "./modules.ts";
import { outermost, propName, unwrap } from "./nodes.ts";
import type { Scopes } from "./scopes.ts";

const TYPE_CONTEXT = new Set(["type_query", "nested_type_identifier", "type_annotation", "type_arguments", "implements_clause", "extends_type_clause", "type_predicate", "asserts"]);
const CONTEXT_ENDS = new Set(["statement_block", "arguments", "call_expression", "new_expression", "arrow_function", "pair", "variable_declarator", "assignment_expression", "class_body", "formal_parameters", "binary_expression", "ternary_expression"]);
const ASSIGN = new Set(["assignment_expression", "augmented_assignment_expression"]);
const JSX_TAGS = new Set(["jsx_opening_element", "jsx_self_closing_element", "jsx_closing_element"]);
const SEE_THROUGH = new Set(["parenthesized_expression", "non_null_expression", "as_expression"]);
const PATTERNS = new Set(["object_pattern", "pair_pattern", "array_pattern", "shorthand_property_identifier_pattern", "object_assignment_pattern", "assignment_pattern", "rest_pattern"]);

const enclosingDeclarator = (t: Flat, n: number): number => {
    const a = t.parent[n];
    if (a < 0) return -1;
    if (t.type[a] === "variable_declarator") return a;
    return PATTERNS.has(t.type[a]) ? enclosingDeclarator(t, a) : -1;
};

const requires = (t: Flat, declarator: number) => declarator >= 0 && requireSpec(t, child(t, declarator, "value"), null) !== null;

const valueKind = (t: Flat, id: number): RefKind => {
    const p = t.parent[id];
    const accessed = (t.type[p] === "member_expression" && t.field[id] === "property") || (t.type[p] === "subscript_expression" && t.field[id] === "index");
    const e = outermost(t, accessed ? p : id, SEE_THROUGH);
    const pt = t.type[t.parent[e]];
    if ((pt === "call_expression" && t.field[e] === "function") || (pt === "new_expression" && t.field[e] === "constructor") || pt === "decorator") return "call";
    if (JSX_TAGS.has(pt) && t.field[e] === "name") return "jsx";
    if (ASSIGN.has(pt) && t.field[e] === "left") return "write";
    return "value";
};

/** The import or export statement a name is part of, a destructured `require()` among them; `a`, the node reached walking up. */
const moduleContext = (t: Flat, id: number, a = t.parent[id]): RefKind | null => {
    if (a < 0) return null;
    switch (t.type[a]) {
        case "import_statement":
            return "import";
        case "export_statement": {
            if (child(t, a, "declaration") >= 0) return null;
            const v = child(t, a, "value");
            if (v >= 0) return unwrap(t, v) === id ? "export" : null;
            return child(t, a, "source") >= 0 ? "import" : "export";
        }
        case "variable_declarator": {
            const nm = child(t, a, "name");
            return requires(t, a) && nm >= 0 && t.type[nm] !== "identifier" ? "import" : null;
        }
        case "statement_block":
        case "program":
            return null;
    }
    return moduleContext(t, id, t.parent[a]);
};

/** Import, export, type and `extends` positions, which outrank how the value is used. */
const contextKind = (t: Flat, id: number): RefKind | null => moduleContext(t, id) ?? typeContext(t, id);

const typeContext = (t: Flat, id: number, a = t.parent[id]): RefKind | null => {
    if (a <= 0) return null;
    const at = t.type[a];
    if (at === "extends_clause") return t.field[id] === "value" || t.parent[id] === a ? "extends" : "type";
    if (at === "class_heritage") return "extends";
    if (TYPE_CONTEXT.has(at)) return "type";
    if (at.endsWith("_statement") || CONTEXT_ENDS.has(at) || (at === "member_expression" && !TYPE_CONTEXT.has(t.type[t.parent[a]] ?? ""))) return null;
    return typeContext(t, id, t.parent[a]);
};

type SiteContext = { t: Flat; scopes: Scopes; importByNode: ReadonlyMap<number, ImportEntry>; exportByName: ReadonlyMap<number, ExportEntry> };

const siteAt = ({ t, scopes }: SiteContext, node: number, name: string, ref: RefKind, form: Site["form"], extra: Partial<Site> = {}): Site => {
    const start = t.start[node];
    return { node, start, line: lineOf(t, start), name, ref, form, scope: scopes.all[scopes.scopeIds[node]], receiver: -1, ...extra };
};

const identifierSite = (c: SiteContext, n: number): Site | undefined => {
    const { t, scopes } = c;
    const p = t.parent[n];
    const pt = t.type[p];
    const name = textOf(t, n);
    switch (pt) {
        // An import specifier's imported name refers to the other module's export.
        case "import_specifier": {
            const entry = c.importByNode.get(n);
            return t.field[n] === "name" && entry ? siteAt(c, n, entry.imported, "import", "import", { importEntry: entry }) : undefined;
        }
        case "import_clause": {
            const entry = c.importByNode.get(n);
            return entry ? siteAt(c, n, name, "import", "import", { importEntry: entry }) : undefined;
        }
        case "namespace_import":
        case "import_require_clause":
        case "namespace_export":
        case "nested_identifier":
        case "internal_module":
        case "module":
            return undefined;
        case "export_specifier": {
            const e = c.exportByName.get(n);
            return t.field[n] === "name" && e ? siteAt(c, n, name, e.kind === "reexport" ? "import" : "export", "export", { exportEntry: e }) : undefined;
        }
    }
    const b = scopes.bindingOfName.get(n);
    if (b) return requireSite(c, n, b.path);
    // An intrinsic element, `<div>`, names nothing.
    if (JSX_TAGS.has(pt) && /^[a-z]/.test(name)) return undefined;
    if (pt === "nested_type_identifier" && t.field[n] === "module") return siteAt(c, n, name, "type", "bare");
    return siteAt(c, n, name, contextKind(t, n) ?? valueKind(t, n), "bare");
};

/** A destructured require: `const { a: x } = require('m')` names m's export a. A name declared otherwise is no site. */
const requireSite = (c: SiteContext, n: number, path: string[] | undefined): Site | undefined => {
    const { t } = c;
    const p = t.parent[n];
    if (!path || path.length === 0 || !requires(t, enclosingDeclarator(t, n))) return undefined;
    return siteAt(c, t.type[p] === "pair_pattern" ? child(t, p, "key") : n, path[path.length - 1], "import", "require", { keyPath: path });
};

const typeIdentifierSite = (c: SiteContext, n: number): Site | undefined => {
    const { t } = c;
    if (c.scopes.bindingOfName.has(n)) return undefined;
    const p = t.parent[n];
    const kind = contextKind(t, n);
    if (t.type[p] !== "nested_type_identifier") return siteAt(c, n, textOf(t, n), kind === "import" || kind === "export" || kind === "extends" ? kind : "type", "bare");
    return t.field[n] === "name" ? siteAt(c, n, textOf(t, n), kind === "import" ? "import" : "type", "member", { receiver: child(t, p, "module") }) : undefined;
};

/** `{ a } = require('m')` names m's export a; any other shorthand pattern writes its name. */
const shorthandPatternSite = (c: SiteContext, n: number): Site | undefined => {
    const { t } = c;
    const b = c.scopes.bindingOfName.get(n);
    if (!b) return siteAt(c, n, textOf(t, n), "write", "bare");
    return b.path && requires(t, enclosingDeclarator(t, n)) ? siteAt(c, n, textOf(t, n), "import", "require", { keyPath: b.path }) : undefined;
};

const propertySite = (c: SiteContext, n: number): Site | undefined => {
    const { t } = c;
    const p = t.parent[n];
    if (t.type[p] !== "member_expression" || t.field[n] !== "property") return undefined;
    const kind = contextKind(t, n);
    return siteAt(c, n, textOf(t, n), kind === "type" || kind === "import" || kind === "export" ? kind : valueKind(t, n), "member", { receiver: child(t, p, "object") });
};

/** `x["name"]`, an identifier as a string: the site starts after the quote. */
const stringIndexSite = (c: SiteContext, n: number): Site | undefined => {
    const { t } = c;
    const p = t.parent[n];
    const name = propName(t, n);
    if (t.type[p] !== "subscript_expression" || t.field[n] !== "index" || !/^[A-Za-z_$#][\w$]*$/.test(name)) return undefined;
    return siteAt(c, n, name, valueKind(t, n), "member", { receiver: child(t, p, "object"), start: t.start[n] + 1 });
};

const SITE_READERS = new Map<string, (c: SiteContext, n: number) => Site | undefined>([
    ["identifier", identifierSite],
    ["type_identifier", typeIdentifierSite],
    ["shorthand_property_identifier", (c, n) => siteAt(c, n, textOf(c.t, n), contextKind(c.t, n) ?? "value", "bare")],
    ["shorthand_property_identifier_pattern", shorthandPatternSite],
    ["property_identifier", propertySite],
    ["private_property_identifier", propertySite],
    ["string", stringIndexSite],
]);

export const sitesOf = (t: Flat, scopes: Scopes, modules: Modules): Site[] => {
    const named = modules.exports.flatMap((e) => (e.kind === "local" || e.kind === "reexport" ? [[e.nameNode, e] as const] : []));
    const c: SiteContext = { t, scopes, importByNode: new Map(modules.imports.map((i) => [i.node, i])), exportByName: new Map(named) };
    const sites: Site[] = [];
    eachNode(t, (n) => {
        const site = n > 0 ? SITE_READERS.get(t.type[n])?.(c, n) : undefined;
        if (site) sites.push(site);
    });
    return sites;
};
