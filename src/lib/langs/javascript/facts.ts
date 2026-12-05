import { fileName } from "../../core/paths.ts";
import { uniqueId } from "../../engine/rule-table.ts";
import { child, children, lineOf, textOf, type Flat } from "../../engine/syntax.ts";
import type { Unit } from "../../engine/pack.ts";
import { componentOf, type Component } from "./components.ts";
import type { FileFacts } from "./facts/file-facts.ts";
import { modulesOf, type Modules } from "./facts/modules.ts";
import { scopesOf, type Scopes } from "./facts/scopes.ts";
import { shapesOf } from "./facts/shapes.ts";
import { sitesOf } from "./facts/sites.ts";
import { unitsOf } from "./facts/units.ts";

/**
 * No syntax error (TypeScript in a block without `lang`, which a preprocessor may take, reads as JavaScript with
 * errors that misplace names), and each top-level statement inside one block, the `;` after it included.
 */
const trusted = (t: Flat, c: Component): boolean =>
    t.errors === 0 && children(t, 0).every((n) => c.blocks.some((b, i) => b.start <= t.start[n] && t.end[n] <= b.end + (i < c.blocks.length - 1 ? 1 : 0)));

/** A component's own unit, its file whole, named as its file is: what its default export is, and where its template's changes go. */
const componentUnit = (path: string, t: Flat, units: readonly Unit[]): Unit => {
    const name = fileName(path);
    const end = t.text.length;
    return { id: uniqueId(new Set(units.map((u) => u.id)), path, 1, name), path, name, qname: name, kind: "value", start: 0, end, startLine: 1, endLine: lineOf(t, Math.max(0, end - 1)), nameLine: 1, docLine: 1, nameStart: 0, node: 0, valueNode: -1 };
};

const fileFacts = (path: string, t: Flat, docTypes: boolean, units: Unit[], scopes: Scopes, modules: Modules): FileFacts => ({
    kind: "own",
    path,
    flat: t,
    docTypes,
    units,
    module: scopes.module,
    scopes: scopes.all,
    scopeIds: scopes.scopeIds,
    sites: sitesOf(t, scopes, modules),
    ...modules,
    ...shapesOf(t, units),
});

/** Svelte 4's `type T = $$Generic<…>`: a type parameter of the component, not a type, so no card stands for it. */
const isSvelteGeneric = (t: Flat, u: Unit): boolean => u.kind === "type" && t.type[u.node] === "type_alias_declaration" && /^\$\$Generic\b/.test(textOf(t, child(t, u.node, "value")));

const componentFacts = (path: string, t: Flat, c: Component): FileFacts | null => {
    const blockOf = (n: number) => c.blocks.find((b) => b.start <= t.start[n] && t.start[n] <= b.end);
    const all = unitsOf(path, t, "component");
    const declared = c.framework === "svelte" ? all.filter((u) => !isSvelteGeneric(t, u)) : all;
    // The outer block's `export default {…}` is the component's own options: no card of its own, its methods the component's.
    const options = declared.find((u) => !u.parent && u.name === "default" && t.type[u.node] === "export_statement" && blockOf(u.node)?.inner === false);
    const own = declared.filter((u) => u !== options);
    const unit = componentUnit(path, t, own);
    const units = [...own.map((u) => (options && u.parent === options.id ? { ...u, parent: unit.id } : u)), unit];
    const scopes = scopesOf(t, units, { inner: (n) => !!blockOf(n)?.inner, generics: c.generics });
    if (scopes.clash) return null;
    const read = modulesOf(t, (n) => blockOf(n)?.inner === false);
    // A component's default export is the component; the code in its blocks is never CommonJS.
    const modules: Modules = { ...read, exports: [...read.exports.filter((e) => e.kind === "star" || e.name !== "default"), { kind: "unit", name: "default", unit }] };
    return {
        ...fileFacts(path, t, c.grammar === "javascript", units, scopes, modules),
        // Module-level assignments are matched by name, which two blocks may each bind.
        protoAliases: new Map(),
        assignments: [],
        component: { framework: c.framework, blocks: c.blocks, inner: scopes.inner, unit },
    };
};

/** A parsed file's facts; null for a component whose tree can't be trusted, or whose blocks both declare a name. */
export const factsOf = (path: string, t: Flat): FileFacts | null => {
    const c = componentOf(path, t.text);
    if (c) return trusted(t, c) ? componentFacts(path, t, c) : null;
    if (c === null) return null;
    const units = unitsOf(path, t, "module");
    return fileFacts(path, t, /\.[mc]?jsx?$/i.test(path), units, scopesOf(t, units), modulesOf(t));
};
