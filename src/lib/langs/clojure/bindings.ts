import { lookup } from "../../core/maps.ts";
import type { Flat } from "../../engine/syntax.ts";
import { formsOf, kwName, pairsOf, partsOf, plainName, symOf, type Platform, type Sym } from "./forms.ts";

/**
 * `later`: the code inside the form (`:or`'s values, a map's keys, a `:- schema`), read with the names in scope but
 * for the name each `:or` default defaults (`defaults`), which it runs before. `symbols` name no var.
 */
export type Binding = { names: string[]; later: number[]; defaults: Map<number, string>; symbols: number[]; data: number[] };

/** Whatever their namespace: `:keys`, `::keys`, `:a/keys`. */
const NAMING_KEYS: ReadonlySet<string> = new Set(["keys", "strs", "syms"]);

/** Null for a binding form taking its key's value. */
const keyRole = (k: Sym | null): "keys" | "as" | "or" | null => {
    if (!k) return null;
    if (NAMING_KEYS.has(k.name)) return "keys";
    return k.ns === null && (k.name === "as" || k.name === "or") ? k.name : null;
};

type Walk = { t: Flat; p: Platform; b: Binding };

const formsIn = (w: Walk, n: number) => formsOf(w.t, n, w.p);

/** By node type; any other form binds nothing and is data. */
const BIND = lookup<(w: Walk, n: number) => void>({
    sym_lit: (w, n) => {
        w.b.symbols.push(n);
        const s = symOf(w.t, n);
        if (s && plainName(w.t, n) !== "&") w.b.names.push(s.name);
    },
    vec_lit: (w, n) => vector(w, formsIn(w, n)),
    map_lit: (w, n) => map(w, formsIn(w, n)),
});

const asData = (w: Walk, n: number) => {
    w.b.data.push(n);
};

const bind = (w: Walk, n: number): void => (BIND(w.t.type[n]) ?? asData)(w, n);

/** `[a b & rest :as all]`; a `:- schema` after a name is code. */
const vector = (w: Walk, vs: readonly number[], i = 0): void => {
    if (i >= vs.length) return;
    const k = kwName(w.t, vs[i]);
    const next = vs[i + 1];
    if (k === null) bind(w, vs[i]);
    if (k === "-" && next !== undefined) w.b.later.push(next);
    if (k === "as" && next !== undefined) bind(w, next);
    return vector(w, vs, k === "-" || k === "as" ? i + 2 : i + 1);
};

/** `{a :a, :keys [b], :as m, :or {b 1}}`. */
const map = (w: Walk, vs: readonly number[]) => pairsOf(vs).forEach(([k, v]) => entry(w, k, v));

const entry = (w: Walk, k: number, v: number): void => {
    const role = keyRole(w.t.type[k] === "kwd_lit" ? partsOf(w.t, k) : null);
    switch (role) {
        case "keys":
            return formsIn(w, v).forEach((x) => {
                w.b.names.push(partsOf(w.t, x)?.name ?? "");
                w.b.symbols.push(x);
            });
        case "as":
            return bind(w, v);
        case "or":
            return defaults(w, formsIn(w, v));
        case null:
            bind(w, k);
            w.b.later.push(v);
            return;
        default: {
            const never: never = role;
            return never;
        }
    }
};

/** `:or {name default …}`. */
const defaults = (w: Walk, vs: readonly number[]) =>
    vs.forEach((x, j) => {
        if (j % 2 === 0) {
            w.b.symbols.push(x);
            return;
        }
        w.b.later.push(x);
        const name = plainName(w.t, vs[j - 1]);
        if (name !== null) w.b.defaults.set(x, name);
    });

export const bindingOf = (t: Flat, p: Platform, form: number): Binding => {
    const w: Walk = { t, p, b: { names: [], later: [], defaults: new Map(), symbols: [], data: [] } };
    bind(w, form);
    return w.b;
};
