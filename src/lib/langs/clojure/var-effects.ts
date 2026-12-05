/** A var's effects are its def forms' and those of the vars they name: the least fixpoint, found in rounds. */

import type { RulesFile } from "../../engine/rule-table.ts";
import { groupToMap } from "../../core/maps.ts";
import { once } from "../../../vendor/es-toolkit.ts";
import { CORE_NS } from "./core.ts";
import { ALIASES, EVALS, LOADS, REFERS } from "./effects.ts";
import type { Platform } from "./forms.ts";
import { libraryOf, meant, type Outline } from "./outline.ts";
import type { Sources } from "./sources.ts";

/** Code read from text (`read-string`, bit 4 of `builds`) may refer, alias or load anything. */
const textEffects = (builds: number): number => (builds & 4 ? REFERS | ALIASES | LOADS : 0);

type Body = { key: string; at: [RulesFile, number] };

/** The fixpoint's state: the values settled, those of the round going on, the round each key was last made in, and whether the round changed one. */
type Rounds = { settled: Map<string, number>; current: Map<string, number>; seen: Map<string, number>; round: number; grew: boolean };

export const createVarEffects = ({ reads, madeMacros, base, fileOf }: Sources) => {
    /** What runs when a multimethod (`ns/name`) or a protocol's method (`name`) is called: its `defmethod`s, the implementations. */
    const bodyIndex = once(() => {
        const bodies = reads().flatMap(({ f, p, o }): Body[] => [
            ...o.fx.methods.flatMap((m) => meant(o, m).map(([ns, name]): Body => ({ key: `${p.key}\n${ns}/${name}`, at: [f, m.top] }))),
            ...o.fx.impls.map((m): Body => ({ key: `${p.key}\n${m.name}`, at: [f, m.top] })),
        ]);
        return new Map([...groupToMap(bodies, (b) => b.key)].map(([key, bs]) => [key, bs.map((b) => b.at)]));
    });
    const bodiesOf = (key: string): [RulesFile, number][] => bodyIndex().get(key) ?? [];

    /** `g` for its own namespace (or `*`); none for Clojure's own, a library, or one no root holds. */
    const holderOf = (ns: string, p: Platform, g: RulesFile, o: Outline): RulesFile | null => {
        if (ns === "*" || ns === o.ns?.name) return g;
        if (CORE_NS.has(ns) || libraryOf(ns)) return null;
        const h = fileOf(ns, p, g);
        return h === "missing" ? null : h;
    };

    // `fixed` reads the round deep in the values it makes, so the round lives here rather than in `settle`'s arguments.
    const rounds: Rounds = { settled: new Map(), current: new Map(), seen: new Map(), round: 0, grew: false };
    /** Settled, the one this round found, or computed from the last round's. */
    const fixed = (key: string, compute: (known: number) => number): number => {
        const done = rounds.settled.get(key);
        if (done !== undefined) return done;
        const known = rounds.current.get(key) ?? 0;
        if (rounds.seen.get(key) === rounds.round) return known;
        rounds.seen.set(key, rounds.round);
        const k = compute(known);
        rounds.grew ||= k !== known;
        rounds.current.set(key, k);
        return k;
    };
    /** One round, then another while the round changed a value; every var the query reached is settled after. */
    const settle = (query: () => number): number => {
        rounds.grew = false;
        rounds.round++;
        const k = query();
        if (rounds.grew) return settle(query);
        rounds.current.forEach((v, key) => rounds.settled.set(key, v));
        rounds.current.clear();
        return k;
    };

    const runs = (g: RulesFile, name: string, p: Platform): [RulesFile, number][] => {
        const o = base(g, p);
        return (o.defs.get(name) ?? []).flatMap((d): [RulesFile, number][] => [
            [g, d.top],
            ...(d.kind === "multi" || d.guess === "multi" ? bodiesOf(`${p.key}\n${o.ns?.name ?? "*"}/${name}`) : []),
            ...(d.kind === "method" ? bodiesOf(`${p.key}\n${name}`) : []),
        ]);
    };
    const varEffects = (g: RulesFile, name: string, p: Platform): number =>
        fixed(`${g.path}\n${p.key}\n${name}`, (known) =>
            runs(g, name, p).reduce((k, [h, top]) => k | (base(h, p).fx.call[top] & ~EVALS) | namedEffects(h, p, top, false) | built(h, p, top, made(g, p, name)), known)
        );
    /**
     * A macro (or a var a meta write makes one) builds code of the names it and its helpers mention; code that `eval`s or
     * `resolve`s names, of those it mentions itself. A helper's `read-string` is no code the form builds, or every helper
     * parsing text would count.
     */
    const built = (g: RulesFile, p: Platform, top: number, macro: boolean): number => {
        const b = base(g, p).fx.builds[top];
        if (b & 2 || macro) return mentions(g, p, top) | textEffects(b);
        return b & 1 ? base(g, p).fx.mention[top] | textEffects(b) : 0;
    };
    const made = (g: RulesFile, p: Platform, name: string): boolean => {
        const keys = madeMacros();
        const own = base(g, p).ns?.name ?? "*";
        return keys.has(`${own}/${name}`) || keys.has(`*/${name}`) || keys.has(`${own}/*`);
    };
    const expands = (g: RulesFile, name: string, p: Platform): boolean => !!base(g, p).defs.get(name)?.some((d) => d.kind === "macro" && !d.guess) || made(g, p, name);
    /** The trigger names a top-level form and the vars it names mention, quoted ones too. */
    const mentions = (g: RulesFile, p: Platform, top: number): number => {
        const o = base(g, p);
        return o.fx.names[top]
            .flatMap((s) => meant(o, s))
            .reduce((k, [ns, name]) => {
                const h = holderOf(ns, p, g, o);
                return h ? k | fixed(`m\n${h.path}\n${p.key}\n${name}`, (known) => runs(h, name, p).reduce((m, [i, t]) => m | mentions(i, p, t), known)) : k;
            }, o.fx.mention[top]);
    };
    /** `loading`: only those that run as the file loads, and macros, which expand into its code; a function its bodies call runs later, in another namespace. */
    const namedEffects = (g: RulesFile, p: Platform, top: number, loading: boolean): number => {
        const o = base(g, p);
        return o.fx.names[top]
            .flatMap((s) => meant(o, s).map(([ns, name]) => ({ now: s.now, ns, name })))
            .reduce((k, { now, ns, name }) => {
                const h = holderOf(ns, p, g, o);
                return h && (!loading || now || expands(h, name, p)) ? k | varEffects(h, name, p) : k;
            }, 0);
    };

    const namedVarEffects = (f: RulesFile, p: Platform, top: number): number => settle(() => namedEffects(f, p, top, false));
    /** A form building code of names (`eval`, `resolve`) adds the names it mentions: it runs as the file loads, or is the file's own. */
    const loadEffects = (f: RulesFile, p: Platform): number => {
        const b = base(f, p);
        return settle(() => b.fx.names.reduce((k, _, top) => k | namedEffects(f, p, top, true) | (b.fx.builds[top] & 1 ? b.fx.mention[top] | textEffects(b.fx.builds[top]) : 0), 0));
    };

    return { namedVarEffects, loadEffects };
};

export type VarEffects = ReturnType<typeof createVarEffects>;
