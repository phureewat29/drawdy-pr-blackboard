/**
 * As the compiler resolves a symbol: a local first; a namespace's own vars, its referred ones, then clojure.core's. A
 * name links only to the one def form the files read prove, and in a `.cljc` file only when every platform reading
 * the site agrees. Protocol and multimethod methods never link: the implementation depends on the receiver or the
 * dispatch.
 */

import type { RulesFile, RulesSite } from "../../engine/rule-table.ts";
import type { Named, Resolver, Unit } from "../../engine/pack.ts";
import { classifier } from "./classify.ts";
import { CORE_NS } from "./core.ts";
import type { Platform } from "./forms.ts";
import { originalName } from "./ns.ts";
import { accessible, libraryOf, ownDef, type Def } from "./outline.ts";
import { createSources, perPlatform } from "./sources.ts";
import { createVarEffects } from "./var-effects.ts";
import { createVars } from "./vars.ts";
import { walkUses, type Use, type Uses } from "./walk.ts";

const reachable = (d: Def | null, p: Platform, byVar: boolean): Def | null => (d && accessible(d, p, byVar) ? d : null);

const program: Resolver["program"] = (files, ctx) => {
    const sources = createSources(files, ctx);
    const { outline, varDef, readerFrom } = createVars(sources, createVarEffects(sources));

    const resolveQualified = (f: RulesFile, p: Platform, u: Use, ns: string): Def | null => {
        const o = outline(f, p);
        // An alias added outside the `ns` form may name a namespace's whole name another.
        if (o.unaliased || (o.aliased && !o.ns?.aliases.has(ns))) return null;
        if (ns === o.ns?.name) return ownDef(o, u.name, u.top, u.at, u.mode === "syntax") ?? null;
        // A namespace by its whole name only where the `ns` form requires it, so that it's loaded.
        const target = o.ns?.aliases.get(ns) ?? (o.ns?.requires.includes(ns) ? ns : null);
        return target === null ? null : reachable(varDef(target, u.name, p, f), p, u.mode === "var" || (u.shown && u.mode === "code"));
    };

    const resolveUse = (f: RulesFile, p: Platform, u: Use): Def | null => {
        const o = outline(f, p);
        if (o.open) return null;
        if (u.mode === "refer") return reachable(varDef(u.ns, u.name, p, f), p, false);
        if (u.mode === "class") {
            const d = ownDef(o, u.name, u.top, u.at, false);
            return d?.kind === "class" ? d : null;
        }
        if (u.ns !== null) return resolveQualified(f, p, u, u.ns);
        if (u.hidden && u.mode === "code") return null;
        const own = ownDef(o, u.name, u.top, u.at, u.mode === "syntax");
        const r = o.ns?.refers.get(u.name);
        if (own !== undefined) return r ? null : own;
        if (o.maybe.has(u.name)) return null;
        if (r) return reachable(varDef(r.ns, r.name, p, f), p, false);
        // Valid code refers each name from one namespace only, and never a private var.
        const found = (o.ns?.referAll ?? []).flatMap((ra) => {
            const name = originalName(ra, u.name);
            const d = name === null || CORE_NS.has(ra.ns) || libraryOf(ra.ns) ? null : varDef(ra.ns, name, p, f);
            return d && !d.private ? [d] : [];
        });
        return found.length === 1 ? found[0] : null;
    };

    const usesOf = perPlatform((f, p): Uses => {
        const o = outline(f, p);
        return walkUses(f.flat, p, o, classifier(o, p, readerFrom(f, p)));
    });

    // A site may reach only a var some file defines (a class `Foo` by `Foo.` too), or one a file refers under another name.
    const names = new Set(
        files.flatMap((f) =>
            sources.platforms(f).flatMap((p) => {
                const o = outline(f, p);
                return [...o.defs.keys(), ...(o.ns?.refers.keys() ?? []), ...(o.ns?.referAll ?? []).flatMap((ra) => [...ra.rename.values()])];
            })
        )
    );

    /** Null when a platform reading the site links it nowhere. */
    const linkOn = (f: RulesFile, p: Platform, s: RulesSite): { unit: Unit; how: Use["how"] } | null | undefined => {
        const u = usesOf(f, p).get(s.node);
        if (u === undefined) return undefined;
        if (u === null) return null;
        const d = resolveUse(f, p, u);
        return d && d.kind !== "method" && d.unit ? { unit: d.unit, how: u.how } : null;
    };

    return (f: RulesFile, s: RulesSite): Named => {
        if (!names.has(s.name) && !names.has(s.name.slice(0, -1))) return [];
        const links = sources.platforms(f).map((p) => linkOn(f, p, s));
        const read = links.filter((l) => l !== undefined);
        if (read.length === 0 || read.some((l) => l === null || l.unit !== read[0]?.unit)) return [];
        const last = read[read.length - 1];
        return last ? [{ ref: last.how, units: [last.unit] }] : [];
    };
};

export const CLOJURE_RESOLVER: Resolver = { program };
