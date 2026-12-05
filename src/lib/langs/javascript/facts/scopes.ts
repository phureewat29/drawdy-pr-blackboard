import { groupBy } from "../../../../vendor/es-toolkit.ts";
import { namedChildren, type Flat } from "../../../engine/syntax.ts";
import type { Unit } from "../../../engine/pack.ts";
import type { Binding, Scope, ScopeKind } from "./file-facts.ts";
import { createBinder } from "./binder.ts";
import { TYPE } from "./bindings.ts";
import { createScopeRules } from "./scope-rules.ts";

export type Scopes = {
    module: Scope;
    all: Scope[];
    scopeIds: Int32Array;
    bindingOfName: Map<number, Binding>;
    /** A component's inner block's scope (`ComponentBlocks`), below the module's. */
    inner: Scope | null;
    /** Some name is declared at the top level of both a component's blocks. */
    clash: boolean;
};

/** `inner`: the statements of a component's inner block (`<script setup>`, Svelte's instance script), whose names the module's other code doesn't see. Imports stay the module's. */
type ComponentBlocks = { inner: (statement: number) => boolean; generics: readonly string[] };

export const scopesOf = (t: Flat, units: readonly Unit[], blocks?: ComponentBlocks): Scopes => {
    const all: Scope[] = [];
    const open = (kind: ScopeKind, parent: Scope | null): Scope => {
        const s: Scope = { id: all.length, kind, parent, bindings: new Map() };
        all.push(s);
        return s;
    };
    const module = open("module", null);
    // A component's inner block runs in a function of its own: its `var`s stay there.
    const innerScope = (b: ComponentBlocks): Scope => {
        const s = open("function", module);
        b.generics.forEach((name) => s.bindings.set(name, [{ name, meaning: TYPE, kind: "typeparam", node: -1, init: -1, typeNode: -1, decl: -1 }]));
        return s;
    };
    const component = blocks && t.first[0] >= 0 && namedChildren(t, 0).some(blocks.inner) ? { blocks, scope: innerScope(blocks) } : null;
    const inner = component?.scope ?? null;
    const binder = createBinder({ t, units, module, inner });
    const { childScope } = createScopeRules(t, open, binder);

    const scopeIds = new Int32Array(t.count);
    const stack = [0];
    // hot path: a walk over every node once, on its own stack. Children are pushed in order and so visited last to first:
    // of two declarations of a name in one scope, the later is bound first.
    for (let n = stack.pop(); n !== undefined; n = stack.pop()) {
        const within = childScope(n, all[scopeIds[n]]);
        // hot path: n's children, a linked list, each given its scope and pushed.
        for (let c = t.first[n]; c >= 0; c = t.next[c]) {
            scopeIds[c] = n === 0 && component?.blocks.inner(c) ? component.scope.id : within.id;
            stack.push(c);
        }
    }
    return { module, all, scopeIds, bindingOfName: binder.bindingOfName, inner, clash: component !== null && clashes(t, [module, component.scope], component.blocks) };
};

const topStatementOf = (t: Flat, n: number): number => (t.parent[n] > 0 ? topStatementOf(t, t.parent[n]) : n);

const clashes = (t: Flat, scopes: readonly Scope[], blocks: ComponentBlocks): boolean => {
    const placed = scopes.flatMap((s) => [...s.bindings].flatMap(([name, list]) => list.filter((b) => b.node >= 0).map((b) => ({ name, inner: blocks.inner(topStatementOf(t, b.node)) }))));
    return Object.values(groupBy(placed, (p) => p.name)).some((same) => new Set(same.map((p) => p.inner)).size > 1);
};
