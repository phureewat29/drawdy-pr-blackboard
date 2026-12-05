import { hasToken, namedChildren } from "../../engine/syntax.ts";
import type { CycleScope } from "../../core/memo.ts";
import type { Members } from "./members.ts";
import type { Core, Frame, KDecl, KFile, Ty } from "./model.ts";
import { callOf, literalTypes, nameOf, navOf } from "./nodes.ts";
import { localDecl, localNames } from "./scopes.ts";
import type { TypeSystem } from "./type-system.ts";

export const createValues = (types: TypeSystem, mb: Members, core: Pick<Core, "framesAt" | "resolveCall" | "mayCast" | "thisMayCast">, { perKey }: CycleScope) => {
    const { framesAt, resolveCall, mayCast, thisMayCast } = core;
    const { membersNamed } = mb;

    const typeMade = perKey(null, (f: KFile, e: number): Ty | null => typeOfNow(f, e));
    const typeOf = (f: KFile, e: number): Ty | null => (e < 0 ? null : typeMade(f, e));
    const typeOfNow = (f: KFile, e: number): Ty | null => {
        const t = f.t;
        const lit = literalTypes(t, e);
        if (lit) return { k: "std", name: lit[0], nullable: false };
        switch (t.type[e]) {
            case "parenthesized_expression":
                return typeOf(f, namedChildren(t, e)[0] ?? -1);
            case "this_expression": {
                if (namedChildren(t, e).length > 0 || mayCast(f, e, "this")) return null;
                const fr = framesAt(f, e)[0];
                return fr && fr.ty !== "unknown" ? fr.ty : null;
            }
            case "unary_expression": {
                // `x!!`: x, not null.
                if (!hasToken(t, e, "!!")) return null;
                const inner = typeOf(f, namedChildren(t, e)[0] ?? -1);
                return inner ? { ...inner, nullable: false } : null;
            }
            case "as_expression": {
                const r = types.resolveType(f, namedChildren(t, e)[1] ?? -1);
                return r && /\bas\?/.test(t.text.slice(t.start[e], t.end[e])) ? { ...r, nullable: true } : r;
            }
            case "identifier":
                return nameType(f, e, nameOf(t, e));
            case "navigation_expression": {
                const nav = navOf(t, e);
                if (!nav || nav.op === "::") return null;
                const name = nameOf(t, nav.name);
                const recv = typeOf(f, nav.receiver);
                if (!recv || recv.k !== "class" || (recv.nullable && nav.op === ".")) return null;
                const p = mb.propertyOf(recv.c, name, { f, n: e, viaThis: t.type[nav.receiver] === "this_expression" });
                if (!p) return null;
                const pt = propertyType(p);
                if (mayCast(f, e, name)) return null;
                return pt && nav.op === "?." ? { ...pt, nullable: true } : pt;
            }
            case "call_expression": {
                const call = callOf(t, e);
                const r = call ? resolveCall(f, call) : null;
                if (!call || !r) return null;
                if (r.cls) return { k: "class", c: r.cls, nullable: false };
                if (r.decl.d.typeParams.length > 0) return null;
                const rt = types.valueType(r.decl.f, r.decl.d.type);
                return rt && navOf(t, call.callee)?.op === "?." ? { ...rt, nullable: true } : rt;
            }
        }
        return null;
    };

    const propertyType = (p: KDecl): Ty | null => {
        const d = p.d;
        if (d.receiver >= 0 || d.delegated || d.mods.has("vararg")) return null;
        if (d.type >= 0) return types.valueType(p.f, d.type);
        return d.getter || d.init < 0 ? null : typeOf(p.f, d.init);
    };

    const nameType = (f: KFile, n: number, name: string): Ty | null => {
        const local = localDecl(f.t, n, name);
        if (local === "other") return null;
        if (local?.mutable) return null;
        if (local) {
            const lt = local.type >= 0 ? types.valueType(f, local.type) : typeOf(f, local.init);
            return lt && !mayCast(f, n, name) ? lt : null;
        }
        // A cast of `this` may make a receiver around more than its declared type, with another property of the name.
        if (localNames(f.t, n).has(name) || mayCast(f, n, name) || thisMayCast(f, n)) return null;
        // A property of the first receiver with a member of the name; one whose members aren't known stops the lookup.
        const decides = (fr: Frame): boolean => fr.ty === "unknown" || fr.ty.k === "param" || (fr.ty.k === "class" && (fr.ty.nullable || membersNamed(fr.ty.c, name)?.length !== 0));
        const fr = framesAt(f, n).find(decides);
        if (!fr || fr.ty === "unknown" || fr.ty.k !== "class" || fr.ty.nullable || membersNamed(fr.ty.c, name) === null) return null;
        const p = mb.propertyOf(fr.ty.c, name, { f, n, viaThis: true });
        return p ? propertyType(p) : null;
    };

    return { typeOf };
};
