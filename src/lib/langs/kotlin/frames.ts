import { childOfType, namedChildren } from "../../engine/syntax.ts";
import type { CycleScope } from "../../core/memo.ts";
import type { Files } from "./files.ts";
import type { Core, Frame, KClass, KFile, Ty } from "./model.ts";
import { argOf, CLASS_LIKE, inBody, lambdaSlot, navOf, placeIn, receiverBefore, stripType, within, type Call } from "./nodes.ts";
import { STD_LAMBDAS } from "./stdlib.ts";
import type { TypeSystem } from "./type-system.ts";

/** Up from a node: whether code there has its class's instance, the companion it doesn't see, and whether a secondary constructor's head is below. */
type Walk = { instance: boolean; skip: KClass | null; beforeInstance: boolean };

export const createFrames = (fx: Files, types: TypeSystem, core: Pick<Core, "calleeOf" | "typeOf">, { perKey }: CycleScope) => {
    const { calleeOf, typeOf } = core;

    /**
     * The implicit receivers of the code at a node, innermost first: lambdas with a receiver, extensions' receivers,
     * each class around (its companion and its supertypes' after it), an inner class's outer class, a nested class's
     * outer classes' companions only.
     */
    const framesAt = perKey([], (f: KFile, n: number): Frame[] => framesNow(f, n));
    const framesNow = (f: KFile, n: number): Frame[] => {
        const t = f.t;
        const ext = (node: number, typeNode: number): Frame[] => (typeNode >= 0 ? [{ kind: "ext", ty: types.resolveType(f, typeNode) ?? "unknown", node }] : []);
        const declReceiver = (x: number): Frame[] => {
            if (t.type[x] === "property_declaration" && inBody(t, x)) return [];
            const d = f.o.byNode.get(x);
            if (d) return ext(x, d.receiver);
            if (t.type[x] !== "function_declaration") return [];
            // A local function: its receiver, if it writes one, from its header.
            const name = namedChildren(t, x).find((c) => t.field[c] === "name") ?? -1;
            return ext(x, receiverBefore(t, x, (c) => c === name));
        };
        // A companion's own constructor part doesn't see the companion (`skip`); a hidden one is unknown.
        const companions = (c: KClass, x: number, skip: KClass | null): Frame[] => {
            const a = types.staticChain(c);
            if (!a) return [{ kind: "companion", ty: "unknown", node: x }];
            return a.flatMap((k): Frame[] => {
                if (!k.d.companion) return [];
                const comp = fx.classOf(k.d.companion);
                return comp === skip ? [] : [{ kind: "companion", ty: comp ? { k: "class", c: comp, nullable: false } : "unknown", node: x }];
            });
        };
        const above = (x: number, w: Walk): Frame[] => {
            if (x < 0) return [];
            const up = (frames: Frame[], next: Walk = w): Frame[] => [...frames, ...above(t.parent[x], next)];
            const ty = t.type[x];
            switch (ty) {
                case "secondary_constructor": {
                    // Its parameters and delegation call (`constructor(x: Int = f()) : this(g())`) run before the class has an instance.
                    const body = childOfType(t, x, "block");
                    return up([], body >= 0 && within(t, n, body) ? w : { ...w, beforeInstance: true });
                }
                case "lambda_literal": {
                    const r = lambdaReceiver(f, x);
                    return up(r === "none" ? [] : [{ kind: "lambda", ty: r, node: x }]);
                }
                case "anonymous_function":
                    return up(ext(x, receiverBefore(t, x, (c) => t.type[c] === "function_value_parameters")));
                case "property_declaration":
                case "function_declaration":
                    return up(declReceiver(x));
                case "enum_entry": {
                    // An entry's arguments run before the enum has an instance; its body is a class of its own no unit stands for.
                    const body = childOfType(t, x, "class_body");
                    return up(body >= 0 && within(t, n, body) ? [{ kind: "class", ty: "unknown", node: x }] : [], { ...w, instance: false });
                }
            }
            if (!CLASS_LIKE.has(ty)) return up([]);
            const place = w.beforeInstance ? "ctor" : placeIn(t, x, n);
            const c = fx.classAt(f, x);
            // An object literal: a receiver of a class no unit stands for; its supertypes' arguments see their companions.
            if (!c) return up(place !== "header" ? [{ kind: "class", ty: "unknown", node: x }] : [], { ...w, beforeInstance: false });
            // Past a class that isn't inner, the classes around are reached only through their companions; an object is its own `this`.
            const own: Frame[] = place === "body" && (w.instance || c.d.kind === "companion" || c.d.kind === "object") ? [{ kind: "class", ty: { k: "class", c, nullable: false }, node: x }] : [];
            // The body and the constructor part see the class's companion and its superclasses' companions (its static scope); the header sees neither.
            const statics = place === "header" ? [] : companions(c, x, w.skip);
            return up([...own, ...statics], { instance: w.instance && c.d.mods.has("inner"), skip: c.d.kind === "companion" && place === "ctor" ? c : w.skip, beforeInstance: false });
        };
        return above(t.parent[n], { instance: true, skip: null, beforeInstance: false });
    };

    /** Known from the parameter it's passed to: a function read's function type, or a standard library function proven to be the one called. */
    const lambdaReceiver = perKey("unknown", (f: KFile, lam: number): Ty | "none" | "unknown" => lambdaReceiverNow(f, lam));
    const lambdaReceiverNow = (f: KFile, lam: number): Ty | "none" | "unknown" => {
        const slot = lambdaSlot(f.t, lam);
        if (!slot) return "unknown";
        const { call, position } = slot;
        const target = calleeOf(f, call);
        if (target === "unknown") return "unknown";
        if (target.kind === "std") return stdLambdaReceiver(f, call, target.name, target.receiver);
        const { f: df, d } = target.decl;
        const p = position >= 0 ? d.params[position] : d.params[d.params.length - 1];
        if (!p || (position >= 0 && d.params.slice(0, position + 1).some((x) => x.vararg))) return "unknown";
        const ft = stripType(df.t, p.type);
        if (ft < 0 || df.t.type[ft] !== "function_type") return "unknown";
        // `R.(A) -> B`: a user type before the parameters.
        const first = namedChildren(df.t, ft)[0];
        if (first === undefined || df.t.type[first] === "function_type_parameters" || df.t.type[first] === "type_modifiers") return "none";
        return types.valueType(df, first) ?? "unknown";
    };

    /** By STD_LAMBDAS' kind: none (`let`), its receiver's (`apply`, `run`), its argument's (`with`). */
    const stdLambdaReceiver = (f: KFile, call: Call, name: string, receiver: number): Ty | "none" | "unknown" => {
        switch (STD_LAMBDAS.get(name)) {
            case "P":
                return "none";
            case "S": {
                // Called bare, the innermost implicit receiver's, which changes nothing.
                if (receiver < 0) return framesAt(f, call.node)[0]?.ty ?? "none";
                const rt = typeOf(f, receiver);
                if (!rt) return "unknown";
                return navOf(f.t, call.callee)?.op === "?." ? { ...rt, nullable: false } : rt;
            }
            case "W": {
                if (call.args.length !== 1 || call.lambda < 0) return "unknown";
                const a = argOf(f.t, call.args[0]);
                return a.name === null ? (typeOf(f, a.value) ?? "unknown") : "unknown";
            }
        }
        return "unknown";
    };

    return { framesAt };
};
