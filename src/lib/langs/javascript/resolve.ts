/** A member whose receiver isn't known makes no link, and a site that may name either of two declarations (`(flag ? a : b).run()`) names neither. */

import { ancestorOfType, child, hasToken, type Flat } from "../../engine/syntax.ts";
import type { Ref, Unit } from "../../engine/pack.ts";
import { scopeAt, type Binding, type ExportEntry, type FileFacts, type Site } from "./facts/file-facts.ts";
import { requireSpec } from "./facts/modules.ts";
import { outermost, propName, unwrap } from "./facts/nodes.ts";
import { bindingOf, NS, TYPE, VALUE } from "./facts/bindings.ts";
import { alongPath, importOf } from "./resolve/bindings.ts";
import type { Access, Context, LinkerConfig } from "./resolve/context.ts";
import { createEvaluator } from "./resolve/evaluator.ts";
import { namespace, unknown, type Val } from "./resolve/values.ts";

/** Svelte's runes, which read like stores: `$state(0)`, `$effect.pre(...)`. */
const RUNES = new Set(["$state", "$derived", "$props", "$bindable", "$effect", "$inspect", "$host"]);
/** Vue's compiler macros: the compiler takes their calls, whatever a name they share is bound to. */
const MACROS = new Set(["defineProps", "defineEmits", "defineExpose", "defineOptions", "defineSlots", "defineModel", "withDefaults"]);

/** Every reference that names a declaration, in the files that can hold a card: the changed files and those that import one. */
export const resolveAll = (files: readonly FileFacts[], changed: ReadonlySet<string>, config: LinkerConfig): Ref[] => {
    const evaluator = createEvaluator(files, config);
    const resolveSite = siteResolver(evaluator);
    const holdsCards = (f: FileFacts) => changed.has(f.path) || f.specifiers.some((spec) => changed.has(evaluator.resolveModule(f.path, spec).path ?? ""));
    return files.filter(holdsCards).flatMap((f) =>
        f.sites.flatMap((s): Ref[] => {
            const units = resolveSite(f, s);
            return units.length > 0 ? [{ path: f.path, start: s.start, line: s.line, ref: s.ref, units }] : [];
        }),
    );
};

const DECLARATOR: ReadonlySet<string> = new Set(["variable_declarator"]);
const PARENS_AND_NON_NULL: ReadonlySet<string> = new Set(["parenthesized_expression", "non_null_expression"]);

const unambiguous = (units: Unit[]): Unit[] => (units.length > 1 ? [] : units);

/** Whether a member expression is assigned through a destructuring pattern (`[a.x] = v`, `({ k: a.x = 1 } = v)`) or a `for` head (`for (a.x of v)`); `c`, the node reached walking up. */
const patternTarget = (t: Flat, e: number, c = e): boolean => {
    const p = t.parent[c];
    if (p < 0) return false;
    const type = t.type[p];
    if (type === "array_pattern" || type === "object_pattern" || type === "rest_pattern" || (type === "pair_pattern" && t.field[c] === "value") || (type === "assignment_pattern" && t.field[c] === "left")) return patternTarget(t, e, p);
    return (type === "assignment_expression" && t.field[c] === "left" && c !== e) || (type === "for_in_statement" && t.field[c] === "left");
};

/** `require('m').a.b`, wrappers seen through: the innermost expression, and the keys read from it in order. */
const memberChain = (t: Flat, n: number): { root: number; keys: string[] } => {
    const e = unwrap(t, n);
    if (t.type[e] !== "member_expression") return { root: e, keys: [] };
    const inner = memberChain(t, child(t, e, "object"));
    return { root: inner.root, keys: [...inner.keys, propName(t, child(t, e, "property"))] };
};

const accessOf = (t: Flat, s: Site): Access => {
    const e = outermost(t, t.parent[s.node], PARENS_AND_NON_NULL);
    const p = t.parent[e];
    if (t.type[p] === "update_expression" || (t.type[p] === "augmented_assignment_expression" && child(t, p, "left") === e)) return "update";
    if (t.type[p] === "unary_expression" && hasToken(t, p, "delete")) return "delete";
    return s.ref === "write" || patternTarget(t, e) ? "write" : "read";
};

/** The declarations one site names; none when it names a local, a key, a global, a package or a member of anything unknown. */
const siteResolver = ({ byPath, resolveModule, importVal, moduleVal, exportVal, bindingVal, evalExpr, receiverVal, memberOf }: Context) => {
    const resolveSite = (f: FileFacts, s: Site): Unit[] => {
        if (s.importEntry) return s.importEntry.imported === "*" ? [] : unambiguous(importVal(f, s.importEntry).units);
        if (s.keyPath) return unambiguous(requiredUnits(f, s.node, s.keyPath));
        if (s.exportEntry) return unambiguous(exportedUnits(f, s.exportEntry));
        return s.form === "bare" ? bareUnits(f, s) : unambiguous(memberUnits(f, s));
    };

    const requiredUnits = (f: FileFacts, node: number, keyPath: readonly string[]): Unit[] => {
        const t = f.flat;
        const declarator = ancestorOfType(t, node, DECLARATOR);
        const required = declarator >= 0 ? evalExpr(f, child(t, declarator, "value")) : unknown("require");
        return alongPath(required, keyPath, followKey)?.units ?? [];
    };

    const localUnits = (f: FileFacts, local: string): Unit[] => {
        const b = bindingOf(f.module, local, VALUE | TYPE | NS);
        if (!b) return [];
        if (b.unit) return [b.unit];
        return b.kind === "import" ? bindingVal(f, b).units : [];
    };

    const exportedUnits = (f: FileFacts, e: ExportEntry): Unit[] => {
        if (e.kind === "local") return localUnits(f, e.local);
        if (e.kind !== "reexport") return [];
        const target = resolveModule(f.path, e.spec);
        return target.path ? (exportVal(target.path, e.imported)?.units ?? []) : [];
    };

    const bareUnits = (f: FileFacts, s: Site): Unit[] => {
        // A component's compiler macros and runes draw nothing.
        if (f.component && (f.component.framework === "vue" ? MACROS : RUNES).has(s.name)) return [];
        const b = bindingOf(s.scope, s.name, f.flat.type[s.node] === "type_identifier" ? TYPE : VALUE | NS);
        return b ? bindingUnits(f, b) : storeUnits(f, s);
    };
    const bindingUnits = (f: FileFacts, b: Binding): Unit[] => {
        if (b.kind === "import") {
            // A namespace import or whole-module require names no declaration itself.
            const entry = importOf(f, b);
            return entry && (entry.imported === "*" || entry.imported === "=") ? [] : unambiguous(bindingVal(f, b).units);
        }
        // `const X = require('m')` (or a member of it) is an alias, as TypeScript reads JavaScript: X names what it holds, when that is
        // one declaration read; the declaration itself when it holds nothing read; nothing when it may hold either of two.
        if (!b.unit) return [];
        const held = requireAlias(f, b);
        return held.length === 0 ? [b.unit] : unambiguous(held);
    };
    /** In a Svelte instance script, `$name` reads the store `name` its top level declares or imports, unless a nearer `name` hides it. */
    const storeUnits = (f: FileFacts, s: Site): Unit[] => {
        const c = f.component;
        if (c?.framework !== "svelte" || !c.inner || f.flat.type[s.node] !== "identifier" || !/^\$[A-Za-z_]/.test(s.name)) return [];
        if (!c.blocks.some((b) => b.inner && b.start <= s.start && s.start < b.end)) return [];
        const name = s.name.slice(1);
        const store = bindingOf(c.inner, name, VALUE);
        return store && store === bindingOf(s.scope, name, VALUE) ? bindingUnits(f, store) : [];
    };

    const memberUnits = (f: FileFacts, s: Site): Unit[] => {
        const t = f.flat;
        // `A.B` in a type is a namespace's member.
        const receiver = t.type[t.parent[s.node]] === "nested_type_identifier" ? evalExpr(f, s.receiver) : receiverVal(f, s.receiver);
        const hit = memberOf(receiver, s.name, accessOf(t, s));
        return hit.found === "yes" ? hit.units : [];
    };

    const requireAlias = (f: FileFacts, b: Binding): Unit[] => {
        const t = f.flat;
        if (b.init < 0 || b.path) return [];
        const { root, keys } = memberChain(t, b.init);
        const spec = requireSpec(t, root, scopeAt(f, root));
        const m = spec === null ? undefined : byPath.get(resolveModule(f.path, spec).path ?? "");
        if (!m) return [];
        // A member path starts from what require() returns.
        return keys.reduce(followKey, keys.length > 0 ? moduleVal(m.path) : wholeVal(m)).units.filter((u) => u !== b.unit);
    };
    const wholeVal = (m: FileFacts): Val => {
        if (m.moduleExports >= 0) return evalExpr(m, m.moduleExports);
        return exportVal(m.path, "default") ?? namespace(m.path);
    };

    const followKey = (v: Val, key: string): Val => {
        const hit = memberOf(v, key);
        return hit.units.length > 0 ? { ...hit.next, units: hit.units } : hit.next;
    };

    return resolveSite;
};
