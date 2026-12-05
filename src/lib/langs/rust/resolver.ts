import type { RulesFile, RulesSite } from "../../engine/rule-table.ts";
import { bindingAt, CLASSY, createResolution } from "../../engine/rule-resolution.ts";
import { once } from "../../../vendor/es-toolkit.ts";
import { named, type Resolver, type Unit } from "../../engine/pack.ts";
import { textOf } from "../../engine/syntax.ts";
import { lendsTo } from "./impls.ts";
import { shadowed, traitModes } from "./probe.ts";
import { RUST_TYPING } from "./typing.ts";

/** `x.f` without a call is a field; `T::f` names the method itself. */
const namesField = (f: RulesFile, s: RulesSite): boolean => s.shape === "member" && s.ref !== "call" && (f.flat.type[f.flat.parent[s.node]] === "field_expression" || f.flat.type[f.flat.parent[s.node]] === "token_tree");

/** The `a` of `a::b` is a type, a module or a crate: types and functions have names of their own. */
const namesTypeOrModule = (f: RulesFile, s: RulesSite): boolean => {
    const parent = f.flat.type[f.flat.parent[s.node]];
    return (parent === "scoped_identifier" || parent === "scoped_type_identifier") && f.flat.field[s.node] === "path";
};

const declaredType = (f: RulesFile, s: RulesSite): number => {
    const r = s.receiver;
    return r >= 0 && f.flat.type[r] === "identifier" ? (bindingAt(s.scope, textOf(f.flat, r), f.flat.start[r])?.typeNode ?? -1) : -1;
};

const program: Resolver["program"] = (files, ctx) => {
    const { siteUnit, ownType, fileOf } = createResolution(files, ctx, RUST_TYPING, () => []);
    const modes = once(() => traitModes(files));

    const keeps = (f: RulesFile, s: RulesSite, u: Unit, g: RulesFile): boolean => {
        if (namesField(f, s)) return u.kind !== "function" && u.kind !== "method";
        if (namesTypeOrModule(f, s)) return CLASSY.has(u.kind) || u.kind === "namespace";
        if (s.shape === "bare") return true;
        // `x.f`, `T::f`: the unit holding f may lend it to some receivers only (impls for some of a type's instances).
        const declared = declaredType(f, s);
        if (!lendsTo(f, s.receiver, declared, g, u.node)) return false;
        // `x.f()`: a trait's method found at an earlier step of the probe than an inherent one wins.
        const traitModesOfName = s.shape === "member" ? modes().get(s.name) : undefined;
        return !(traitModesOfName && shadowed(f.flat, s.receiver, declared, g.flat, u.node, traitModesOfName));
    };

    return (f, s) => {
        const u = siteUnit(f, s);
        return named(u && keeps(f, s, u, fileOf(u)) && !ownType(f, s.start, u) ? u : null, s.ref);
    };
};

export const RUST_RESOLVER: Resolver = { program };
