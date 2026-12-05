import type { RulesFile, RulesSite } from "../../engine/rule-table.ts";
import { ancestorOfType, childOfType, type Flat } from "../../engine/syntax.ts";
import { named, type Named } from "../../engine/pack.ts";
import type { Files } from "./files.ts";
import { ctorCands } from "./members.ts";
import type { Core, KFile, Resolved } from "./model.ts";
import { callAround, callOf, nameOf, navOf, typeParts, valueArgs, type Call, type Nav } from "./nodes.ts";
import { argsOf, type Overloads } from "./overloads.ts";
import type { TypeSystem } from "./type-system.ts";

type Calls = Pick<Core, "qualifierClass"> & {
    resolveBareCall: (f: KFile, n: number, name: string, call: Call) => Resolved | null;
    resolveMemberCall: (f: KFile, recv: number, op: string, name: string, call: Call) => Resolved | null;
};

const TYPE_MODIFIERS: ReadonlySet<string> = new Set(["type_modifiers"]);

/** The qualifier a capitalized name stands in: itself as a receiver (`Foo.bar`), or `Outer.Inner` as one (`Outer.Inner.x`); -1 for neither. */
const qualifierAt = (t: Flat, n: number, nav: Nav): number => {
    if (nav.receiver === n) return n;
    return nav.name === n && nav.op === "." && t.type[t.parent[t.parent[n]]] === "navigation_expression" ? t.parent[n] : -1;
};

export const createSites = (fx: Files, types: TypeSystem, ov: Overloads, calls: Calls) => {
    /** `class A : B(…)` names B's constructor too. */
    const typeSite = (f: KFile, n: number): Named => {
        const t = f.t;
        const ut = t.parent[n];
        const parts = typeParts(t, ut).map((p) => p.name);
        const i = parts.indexOf(n);
        if (i < 0) return [];
        const c = i === 0 ? types.lookupClassifier(f, n, nameOf(t, n)) : types.qualifiedClass(f, parts.slice(0, i + 1));
        if (!c || !fx.linkable(f, c)) return [];
        const out = named(fx.unitOf(c), "type");
        const ci = t.parent[ut];
        if (i !== parts.length - 1 || t.type[ci] !== "constructor_invocation" || t.type[t.parent[ci]] !== "delegation_specifier") return out;
        // An abstract or sealed superclass: its constructors are what the subclass calls.
        const cs = ctorCands(c);
        const abstract = !cs || cs.length === 0;
        const call: Call = { node: ci, callee: ut, typeArgs: -1, args: valueArgs(t, childOfType(t, ci, "value_arguments")), lambda: -1 };
        const args = argsOf(t, call);
        const live = (abstract ? c.d.ctors.map((d) => ({ f: c.f, d })) : cs).filter((k) => ov.verdictOf(f, args, k) !== "no");
        if (live.length !== 1 || (abstract && c.d.kind !== "class")) return out;
        return [...out, ...named(fx.ctorUnit(live[0], c), "call", fx.unitOf(c))];
    };

    const importSite = (f: KFile, n: number): Named => {
        const imp = f.o.imports.find((i) => i.nameNode === n);
        const got = imp && !imp.star ? fx.importTargets(f, imp.path) : null;
        return got?.length === 1 && fx.linkable(f, got[0]) ? named(fx.unitOf(got[0]), "import") : [];
    };

    const valueSite = (f: KFile, n: number): Named => {
        const t = f.t;
        const p = t.parent[n];
        const nav = navOf(t, p);
        if (!nav || !/^[A-Z]/.test(nameOf(t, n))) return [];
        const q = qualifierAt(t, n, nav);
        if (q < 0) return [];
        const c = calls.qualifierClass(f, q);
        return c && c !== "unknown" && fx.linkable(f, c) ? named(fx.unitOf(c), "type") : [];
    };

    const callSite = (f: KFile, n: number, call: Call): Named => {
        const t = f.t;
        const nav = call.callee === n ? null : navOf(t, call.callee);
        if (call.callee !== n && (!nav || nav.name !== n || nav.op === "::")) return [];
        const r = nav ? calls.resolveMemberCall(f, nav.receiver, nav.op, nameOf(t, n), call) : calls.resolveBareCall(f, n, nameOf(t, n), call);
        if (!r) return [];
        return r.cls ? named(fx.ctorUnit(r.decl, r.cls), "call", fx.unitOf(r.cls)) : named(fx.unitOf(r.decl), "call");
    };

    return (g: RulesFile, s: RulesSite): Named => {
        const f = fx.fileOf(g);
        if (!f || f.doubt) return [];
        const t = f.t;
        const n = s.node;
        // An annotation on a type (`Map<@A(B::class) K, V>`): read nowhere else, so drawn nowhere.
        if (ancestorOfType(t, n, TYPE_MODIFIERS) >= 0) return [];
        if (s.ref === "import") return importSite(f, n);
        const p = t.parent[n];
        if (t.type[p] === "user_type") return typeSite(f, n);
        // The callee of a call: the name itself, or the name a navigation ends with.
        const head = t.type[p] === "navigation_expression" && navOf(t, p)?.name === n ? p : n;
        const call = callOf(t, callAround(t, head));
        return call && call.callee === head ? callSite(f, n, call) : valueSite(f, n);
    };
};
