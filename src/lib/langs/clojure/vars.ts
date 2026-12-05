import { mapAllOrNull } from "../../core/lists.ts";
import type { RulesFile } from "../../engine/rule-table.ts";
import { omit, once } from "../../../vendor/es-toolkit.ts";
import type { Reader } from "./classify.ts";
import { CORE_NS } from "./core.ts";
import { ALIASES, LOADS, MACROS, REFERS, UNALIASES } from "./effects.ts";
import { CLJ, type Platform, type Sym } from "./forms.ts";
import { libraryOf, MAY_BE_MACROS, meant, readOutline, type Def, type Outline } from "./outline.ts";
import { asksMacros, perPlatform, type Sources } from "./sources.ts";
import type { VarEffects } from "./var-effects.ts";

export const createVars = ({ reads, madeMacros, keeps, base, fileOf }: Sources, effects: VarEffects) => {
    /** `ns/name`, `*` for any. */
    const interned = once((): Set<string> => new Set(reads().flatMap(({ o }) => o.fx.interns.map((s) => `${s.ns}/${s.name}`))));

    /** `ns/name`, `ns/*` for any of a namespace. Through a wrapper, or a var the meta write can't name: those the top-level form names, finds or takes. */
    const macroVars = once((): Set<string> => {
        const keysOf = (o: Outline, s: Sym) => meant(o, s).map(([ns, name]) => `${ns}/${name}`);
        const taken = reads().flatMap(({ f, p, o }) =>
            o.fx.vars.flatMap((vs, top) => (vs.length && (o.fx.call[top] | effects.namedVarEffects(f, p, top)) & MACROS ? vs.flatMap((s) => keysOf(o, s)) : []))
        );
        return new Set([...madeMacros(), ...taken]);
    });

    /**
     * With the effects of the vars its code names (a wrapper's `require` or `load`), and the vars an `alter-meta!` makes
     * macros. A new outline: the file's own (`base`) stays as var-effects reads it.
     */
    const outline = perPlatform((f, p): Outline => {
        const b = base(f, p);
        const bits = b.fx.bits.reduce((a, x) => a | x, 0);
        const extra = effects.loadEffects(f, p) & (REFERS | LOADS | ALIASES | UNALIASES);
        const o = extra & ~bits ? readOutline(f, p, { keep: keeps(f, p), extra }) : b;
        const own = o.ns?.name ?? "*";
        const interns = interned();
        const keys = macroVars();
        const madeMacro = (name: string) => keys.has(`${own}/${name}`) || keys.has(`*/${name}`) || keys.has(`${own}/*`);
        const asMacro = (d: Def): Def => (MAY_BE_MACROS.has(d.kind) || d.guess ? { ...omit(d, ["guess"]), kind: "macro" } : d);
        return {
            ...o,
            // A file with a parse error proves nothing; another file's `intern` may define any var of the namespace, or one name.
            open: o.open || f.flat.errors > 0 || interns.has(`${own}/*`),
            maybe: new Set([...o.maybe, ...[...o.defs.keys()].filter((name) => interns.has(`${own}/${name}`) || interns.has(`*/${name}`))]),
            defs: new Map([...o.defs].map(([name, ds]) => [name, madeMacro(name) ? ds.map(asMacro) : ds])),
        };
    });

    /** Null when the file names another namespace or may hold more. */
    const defsIn = (g: RulesFile, ns: string, name: string, p: Platform): Def[] | null => {
        const o = outline(g, p);
        return o.ns?.name !== ns || o.open || o.maybe.has(name) ? null : (o.defs.get(name) ?? []);
    };

    /** ClojureScript's macros come from the namespace's Clojure file; a `.cljc` file's `:cljs` branch may define one for self-hosted ClojureScript too. */
    const withMacros = (defs: Def[], ns: string, name: string, p: Platform, from: RulesFile): Def[] | null => {
        const c = fileOf(ns, CLJ, from);
        if (c === null) return null;
        if (c === "missing") return defs;
        const read = mapAllOrNull(c.path.endsWith(".cljc") ? [CLJ, p] : [CLJ], (q) => defsIn(c, ns, name, q));
        return read && [...defs, ...read.flat().filter((d) => d.kind === "macro")];
    };

    const varDef = (ns: string, name: string, p: Platform, from: RulesFile): Def | null => {
        if (CORE_NS.has(ns) || libraryOf(ns)) return null;
        const g = fileOf(ns, p, from);
        if (g === null) return null;
        const own = g === "missing" ? [] : defsIn(g, ns, name, p);
        if (!own) return null;
        const macros = asksMacros(p, ns, outline(from, p), g, (h) => outline(h, p));
        if (!macros && g === "missing") return null;
        const defs = macros ? withMacros(own, ns, name, p, from) : own;
        if (!defs) return null;
        // One form read on two platforms is one def; a record's or type's class is no var another namespace reaches.
        return new Set(defs.map((d) => d.unit ?? d)).size === 1 && defs[0].kind !== "class" ? defs[0] : null;
    };

    const readerFrom = (from: RulesFile, p: Platform): Reader => ({
        varDef: (ns, name) => varDef(ns, name, p, from),
        defsOf: (ns, name) => {
            const g = fileOf(ns, p, from);
            return g && g !== "missing" ? defsIn(g, ns, name, p) : null;
        },
    });

    return { outline, varDef, readerFrom };
};
