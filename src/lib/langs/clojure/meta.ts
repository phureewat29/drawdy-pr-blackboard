import type { Flat } from "../../engine/syntax.ts";
import { formsOf, partsOf, plainName, type Platform } from "./forms.ts";

/** Whether a form surely is no `:macro` key. */
const notMacro = (t: Flat, x: number | undefined): boolean => {
    const k = x !== undefined && t.type[x] === "kwd_lit" ? partsOf(t, x) : null;
    return !!k && !(k.ns === null && k.name === "macro");
};

/** Whether a map surely holds no `:macro`: one written out, or `select-keys` of keys written out. */
const noMacros = (t: Flat, p: Platform, x: number): boolean => {
    const vs = formsOf(t, x, p);
    if (t.type[x] === "map_lit") return vs.every((k, i) => i % 2 === 1 || notMacro(t, k));
    return t.type[x] === "list_lit" && plainName(t, vs[0]) === "select-keys" && t.type[vs[2]] === "vec_lit" && formsOf(t, vs[2], p).every((k) => notMacro(t, k));
};

/** Whether `(alter-meta! v f args…)` or `(reset-meta! v m)` surely leaves `:macro` alone: `dissoc`; `assoc`, `update`, `assoc-in` or `update-in` of other keys; `merge` of maps without it. */
export const leavesMacro = (t: Flat, p: Platform, name: "alter-meta!" | "reset-meta!", args: readonly number[]): boolean => {
    if (name === "reset-meta!") return args.length === 1 && noMacros(t, p, args[0]);
    const rest = args.slice(1);
    switch (plainName(t, args[0])) {
        case "dissoc":
            return true;
        case "assoc":
            return rest.every((x, i) => i % 2 === 1 || notMacro(t, x));
        case "update":
            return notMacro(t, rest[0]);
        case "assoc-in":
        case "update-in":
            return t.type[rest[0]] === "vec_lit" && notMacro(t, formsOf(t, rest[0], p)[0]);
        case "merge":
            return rest.every((x) => noMacros(t, p, x));
    }
    return false;
};
