import type { Flat } from "../../../engine/syntax.ts";
import type { RefKind, Unit } from "../../../engine/pack.ts";
import type { Block, Component } from "../components.ts";

export type BindingKind = "var" | "let" | "const" | "param" | "function" | "class" | "import" | "type" | "enum" | "namespace" | "catch" | "typeparam";

export type Binding = {
    name: string;
    /** What the name means: `VALUE`, `TYPE` and `NS` flags. */
    meaning: number;
    kind: BindingKind;
    /** The name token. */
    node: number;
    init: number;
    typeNode: number;
    /** Where a destructured name sits in its initializer: `const { a: { b } } = x` gives b ["a", "b"]. */
    path?: string[];
    /** The declaration node: function, class, interface, enum, namespace, import specifier. */
    decl: number;
    /** A unit this binding names, at module level. */
    unit?: Unit;
};

export type ScopeKind = "module" | "function" | "arrow" | "block" | "class" | "catch" | "for" | "type";

export type Scope = {
    id: number;
    kind: ScopeKind;
    parent: Scope | null;
    bindings: Map<string, Binding[]>;
};

export type Site = {
    /** The name token. */
    node: number;
    start: number;
    line: number;
    name: string;
    ref: RefKind;
    form: "bare" | "member" | "import" | "export" | "require";
    scope: Scope;
    /** Member access: the object expression (`this`, `app`, `this.cursor`). */
    receiver: number;
    importEntry?: ImportEntry;
    /** Require-destructuring sites: the key path into the module. */
    keyPath?: string[];
    exportEntry?: ExportEntry;
};

export type ImportEntry = {
    local: string;
    spec: string;
    /** `default`, `*` (namespace), `=` (whole module: `import x = require()`), or a name. */
    imported: string;
    /** The imported name's token; for a default, namespace or `import x = require()` import, the local name's. */
    node: number;
};

export type ExportEntry =
    | { kind: "local"; name: string; local: string; nameNode: number }
    | { kind: "expr"; name: string; value: number }
    | { kind: "reexport"; name: string; spec: string; imported: string; nameNode: number }
    | { kind: "star"; spec: string }
    | { kind: "namespace"; name: string; spec: string }
    /** A component's default export: the component itself. */
    | { kind: "unit"; name: string; unit: Unit };

export type Member = {
    name: string;
    static: boolean;
    kind: "method" | "get" | "set" | "field" | "param" | "this" | "proto" | "pair" | "shorthand" | "signature";
    unit?: Unit;
    /** Value expression: field initializer, assignment right side, pair value. */
    value: number;
    typeNode: number;
    /** A `this.x = v` that runs only on some paths (under an if, a ternary, `&&`, a loop, a catch). */
    conditional?: boolean;
    /** A class field's own node, for its JSDoc type when it has no value. */
    decl?: number;
};

export type Shape = {
    name: string;
    kind: "class" | "function" | "object" | "interface" | "namespace";
    members: Member[];
    /** `extends` expression of a class, or the extended types of an interface. */
    heritage: number[];
    /** Spread or computed keys, or an index signature, make the member list incomplete. */
    open: boolean;
};

export type FileFacts = {
    kind: "own";
    path: string;
    flat: Flat;
    /** JavaScript, whose JSDoc types TypeScript reads as declared ones (`facts/jsdoc.ts`). */
    docTypes: boolean;
    units: Unit[];
    module: Scope;
    /** Every scope, by id. */
    scopes: Scope[];
    /** Per node, the id of the scope it sits in. */
    scopeIds: Int32Array;
    sites: Site[];
    imports: ImportEntry[];
    exports: ExportEntry[];
    /** `module.exports = <expr>` or `export = <expr>`: the expression node. */
    moduleExports: number;
    /** Every module specifier: imports, re-exports, require() and import(). */
    specifiers: string[];
    /** Shapes by declaration node: classes, constructor functions, object literals, interfaces, namespaces. */
    shapes: Map<number, Shape>;
    /** `const P = X.prototype` and `const P = (X.prototype = {})`: P's name to X's name. */
    protoAliases: Map<string, string>;
    /** Module-level `X.prototype.y = v`, `P.y = v` and `X.y = v` assignments, by X's name; `*` takes an object's members. */
    assignments: { owner: string; proto: boolean; name: string; value: number; unit?: Unit }[];
    /** A Vue or Svelte component's blocks, its inner block's scope, and its own unit, the file whole. */
    component?: { framework: Component["framework"]; blocks: Block[]; inner: Scope | null; unit: Unit };
};

export const scopeAt = (f: FileFacts, n: number): Scope => f.scopes[f.scopeIds[n]];
