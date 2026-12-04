/**
 * A name resolves only when its scopes, imports or receiver's type leave exactly one declaration; anything less, such
 * as a member a base not read could hold, makes no link.
 */

import type { RulesFile } from "./rule-table.ts";
import { indexFiles } from "./rule-resolution/files.ts";
import { createTypeMembers } from "./rule-resolution/members.ts";
import { createModules } from "./rule-resolution/modules.ts";
import { createSites } from "./rule-resolution/sites.ts";
import { createValues } from "./rule-resolution/values.ts";
import type { ModuleContext, ModuleFiles } from "./pack.ts";
import type { Flat } from "./syntax.ts";

export { CLASSY, MAX_DEPTH } from "./rule-resolution/model.ts";
export { bindingAt, seenAt } from "./rule-resolution/scopes.ts";

export type Hint =
    | { kind: "self" }
    | { kind: "selfclass" }
    | { kind: "super" }
    | { kind: "name"; node: number }
    | { kind: "member"; object: number; name: string }
    | { kind: "path"; qualifier: number; name: string }
    | { kind: "new"; type: number }
    | { kind: "call"; callee: number };

/** A type expression, unwrapped of pointers, references and optionals. */
export type TypeName = { kind: "name"; node: number } | { kind: "qualified"; qualifier: number; name: string } | { kind: "self" };

/** With a written type or a value; `onSelf` when a method sets it on `self`. */
export type Field = { name: string; typeNode: number; init: number; onSelf: boolean };

/** Files that share one scope (Go's packages): a type is its package and its name, and a name no scope binds may be another file's of the package. */
type Packages = {
    keyOf: (path: string, t: Flat) => string | null;
    /** The name a file gives its package (Go's package clause), which a name guessed from an import's path must match. */
    ownName: (t: Flat) => string | null;
    /** Whether a file sees another file's package-level names (Go: a `_test.go` file's only from tests, and only a file its build holds). */
    sees: (from: RulesFile, to: RulesFile) => boolean;
};

export type Typing = {
    hint: (t: Flat, e: number) => Hint | null;
    typeName: (t: Flat, typeNode: number) => TypeName | null;
    /** A function unit's written result type, its only result or result `index`, or -1. */
    returnType: (t: Flat, unitNode: number, index?: number) => number;
    /** Whether reading a method's name gives its result (Python's `@property`). */
    property?: (t: Flat, unitNode: number) => boolean;
    /** The type a unit belongs to without nesting in it (Go's receiver, the type a Rust impl implements), or -1. */
    ownerType?: (t: Flat, unitNode: number) => number;
    /** Whether a class-like unit holds its members by nesting (Python's classes, Rust's traits) rather than through owner types. */
    nests: (t: Flat, unitNode: number) => boolean;
    /** Whether a unit with an owner type lends it its members: a Rust inherent impl does, a trait impl doesn't. */
    ownsMembers?: (t: Flat, unitNode: number) => boolean;
    /** Where a class's members are found: among what it declares, or (Python) in what its body binds, through its bases in C3 order, an attribute set on `self` hiding a method. */
    members: "declared" | "class-body";
    fields?: (t: Flat, unitNode: number) => Field[];
    /** What a type name no declaration read stands for: unknown, or (Rust) one type in its module, keyed by module and name. */
    unreadTypes: "unknown" | "module";
    packages?: Packages;
    /** Names that are never a repository declaration where they're written bare (`print`, `len`). */
    builtins?: ReadonlySet<string>;
    /** The class-like node whose `self` a node means (a `self` parameter, `super()`, Rust's `Self`), or -1 for a class with no unit, inside a function. Without it, the class unit around. */
    selfClass?: (t: Flat, n: number) => number;
    /** Whether a site is a class body's annotation (Python), read after the body ran when annotations are deferred: "deferred" when the file defers them, "unknown" when the Python version decides. */
    deferredAnnotation?: (t: Flat, site: number) => "deferred" | "unknown" | null;
    /** Which names a star import takes from a module (Python: a literal `__all__`, else the public ones), or "unknown" when `__all__` isn't a literal. */
    starNames?: (f: RulesFile) => ((name: string) => boolean) | "unknown";
};

export const createResolution = (files: readonly RulesFile[], ctx: ModuleContext, typing: Typing, moduleFiles: ModuleFiles) => {
    const fx = indexFiles(files, typing);
    const modules = createModules(fx, moduleFiles, ctx);
    // createTypeMembers may only store these functions, never call them: `values` exists once createValues returns.
    const members = createTypeMembers(fx, { typeKey: (...args) => values.typeKey(...args), exprVal: (...args) => values.exprVal(...args) });
    const values = createValues(fx, modules, members);
    members.index();
    return createSites(fx, values);
};
