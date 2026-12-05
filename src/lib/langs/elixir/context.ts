import { perKey } from "../../core/memo.ts";
import { child, childOfType, textOf } from "../../engine/syntax.ts";
import { firstPart } from "../../core/text.ts";
import type { Ctx, File } from "./model.ts";
import { CODE_AS_DATA, CUSTOM_OPS, KERNEL, KERNEL_OPS, KERNEL_SIGILS, STDLIB, TEST_BODIES, TYPESPECS } from "./names.ts";
import { arityAt, BODIES, bodyOf, defKind, nameOf, opOf, segmentsOf, unquotes, within } from "./nodes.ts";
import { defsNamed, FUNCTIONS, unitOfDefs, type Mod } from "./outline.ts";
import type { Scope } from "./scope.ts";
import type { Uses } from "./uses.ts";

/**
 * Walking out from a node: `fun` is null until a module or a function is met; `calls` are the calls around, whose
 * arguments must run as written, each with whether it runs in a function; `pending`, those not placed yet.
 */
type Walk = { mod: Mod | null; unquoted: boolean; fun: boolean | null; calls: readonly { call: number; inFun: boolean }[]; pending: readonly number[] };

const START: Walk = { mod: null, unquoted: false, fun: null, calls: [], pending: [] };

const placed = (w: Walk, inFun: boolean): Walk => ({ ...w, calls: [...w.calls, ...w.pending.map((call) => ({ call, inFun }))], pending: [], fun: w.fun ?? inFun });

export const createContext = ({ defines, unmark, publicFunction }: Uses, { kernelGives, exunitGives, builtInCall, importedFunction }: Scope) => {
    const nameEvaluates = (file: File, call: number, target: number, arity: number, fun: boolean): boolean => {
        const { t, o } = file;
        const name = textOf(t, target);
        const own = fun ? defsNamed(o, o.modAround(call), name, arity) : [];
        const seen = o.visible(call, t.start[call]);
        if (own.length > 0) return !!unitOfDefs(file.units, own, FUNCTIONS);
        return builtInCall(file, seen, name, arity) || !!importedFunction(file, seen, name, arity);
    };

    /** No macro is called through a value (`fun.(x)`) or an Erlang module (`:ets.insert(…)`). */
    const dotEvaluates = (file: File, call: number, target: number, arity: number): boolean => {
        const { t, o } = file;
        const left = child(t, target, "left");
        const right = child(t, target, "right");
        const segs = segmentsOf(t, left);
        if (!segs || right < 0) return t.type[left] !== "alias";
        const seen = o.visible(call, t.start[call]);
        const mod = unmark(file, o.moduleName(segs, seen, call), seen);
        const fn = textOf(t, right);
        if (defines(mod ?? "")) return !!publicFunction(file, mod, seen, fn, arity);
        const root = firstPart(mod ?? "");
        // Kernel's own calls, `Kernel.++(…)`, evaluate as written; not `Kernel.SpecialForms.quote(…)` nor `IEx.Helpers.h(…)`.
        const data = CODE_AS_DATA.has(root) && !(mod === "Kernel" && (KERNEL.has(fn) || KERNEL_OPS.has(fn)));
        return STDLIB.has(root) && !data;
    };

    /** Surely evaluates its arguments as written: never a macro's or one no file proves. */
    const evaluatesAt = (file: File, call: number, fun: boolean): boolean => {
        const target = child(file.t, call, "target");
        const arity = arityAt(file.t, call);
        if (arity === null) return false;
        switch (file.t.type[target]) {
            case "identifier":
                return nameEvaluates(file, call, target, arity, fun);
            case "dot":
                return dotEvaluates(file, call, target, arity);
        }
        return false;
    };
    // No call's answer depends on its own: the `false` a cache holds while one is made is never read.
    const inFunction = perKey(false, (file: File, call: number) => evaluatesAt(file, call, true));
    const inBody = perKey(false, (file: File, call: number) => evaluatesAt(file, call, false));

    /** A custom sigil, a type (the right of `::`: a typespec, a bitstring's segment), or a library operator's operands (`~>`). */
    const opaqueAt = (file: File, n: number, prev: number): boolean => {
        const { t, o } = file;
        if (t.type[n] === "sigil" && !KERNEL_SIGILS.has(textOf(t, childOfType(t, n, "sigil_name")))) return true;
        if (t.field[prev] === "right" && opOf(t, n) === "::") return true;
        if (!/_operator$/.test(t.type[n])) return false;
        const op = opOf(t, n).replace(/\s+/g, " ").replace("not in", "in");
        return CUSTOM_OPS.has(op) || (KERNEL_OPS.has(op) && !kernelGives(file, o.visible(n, t.start[n]), op, t.type[n] === "binary_operator" ? 2 : 1));
    };

    /**
     * Null where the code isn't run as written (a template, a typespec, a custom sigil, a possible macro's arguments,
     * `defguard`'s and `defn`'s bodies). What `unquote` holds runs where its quote is built (`unquotes`): the template
     * around it is skipped.
     */
    const contextOf = (file: File, from: number): Ctx | null => {
        const { t, o } = file;
        if (o.odd(o.modAround(from))) return null;
        const walk = (n: number, prev: number, w: Walk): Ctx | null => {
            if (n < 0) return settled(file, placed(w, false));
            if (!w.unquoted && opaqueAt(file, n, prev)) return null;
            const up = (next: Walk) => walk(t.parent[n], n, next);
            if (t.type[n] !== "call" || t.field[prev] === "target") return up(w);
            const name = nameOf(t, n) ?? "";
            if (name === "quote" && !within(t, from, bodyOf(t, n))) return up(w);
            if (name === "quote") return w.unquoted && unquotes(t, n) ? up({ ...w, unquoted: false }) : null;
            if (w.unquoted) return up(w);
            if (name === "unquote" || name === "unquote_splicing") return up({ ...w, unquoted: true });
            const opened = o.modAt.get(n);
            if (opened) return up({ ...placed(w, false), mod: w.mod ?? opened });
            const kind = defKind(t, n);
            if (kind) return BODIES.has(kind) ? up(placed(w, true)) : null;
            // `@doc "…#{f()}"` runs in the module's body; `@spec f(t) :: t` writes types.
            if (opOf(t, t.parent[n]) === "@") return TYPESPECS.has(name) ? null : up(w);
            const test = TEST_BODIES.has(name) && within(t, from, bodyOf(t, n)) && exunitGives(file, o.visible(n, t.start[n]), name, arityAt(t, n) ?? -1);
            const at = test ? placed(w, true) : w;
            return up({ ...at, pending: [...at.pending, n] });
        };
        return walk(t.parent[from], from, START);
    };

    const settled = (file: File, w: Walk): Ctx | null =>
        w.unquoted || w.calls.some(({ call, inFun }) => !(inFun ? inFunction : inBody)(file, call)) ? null : { mod: w.mod, fun: w.fun ?? false };

    return { contextOf };
};
