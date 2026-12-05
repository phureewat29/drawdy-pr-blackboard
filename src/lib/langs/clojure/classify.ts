import { lastPart } from "../../core/text.ts";
import { CORE_MACROS, CORE_NS, DEFINES, SPECIAL, type Shape } from "./core.ts";
import type { Platform, Sym } from "./forms.ts";
import { coreName, originalName, targetOf } from "./ns.ts";
import { accessible, libraryOf, ownDef, type Def, type Outline } from "./outline.ts";
import type { Classify } from "./walk.ts";

/** What the other files say of a namespace's vars; without a reader, a var only they could prove is unknown. */
export type Reader = { varDef: (ns: string, name: string) => Def | null; defsOf: (ns: string, name: string) => Def[] | null };

/** A name a library marks `unknown` may be any macro; one it doesn't list is a function's. */
const libShape = (shape: Shape | undefined): Shape => (shape === "unknown" ? "macro" : (shape ?? "call"));

/** A guessed macro or no def is unknown. */
const defShape = (d: Def | null | undefined): Shape => {
    if (!d || d.guess) return "unknown";
    return d.kind === "macro" ? "macro" : "call";
};

/** Another namespace's private var is unknown; one no file read proves a function's may be a macro the code shows by name. */
const varShape = (d: Def | null, p: Platform): Shape => {
    if (!d) return "macro";
    if (!accessible(d, p, false)) return "unknown";
    return d.kind === "macro" ? defShape(d) : "call";
};

const headShape = (ns: string, name: string, p: Platform, reader: Reader | null): Shape => {
    if (CORE_NS.has(ns)) return SPECIAL.get(name) ?? CORE_MACROS.get(name) ?? "call";
    const lib = libraryOf(ns);
    if (lib) return libShape(lib.get(name));
    const defined = DEFINES.get(name);
    if (defined) return name === "def" ? "unknown" : defined[1];
    return reader ? varShape(reader.varDef(ns, name), p) : "unknown";
};

export const classifier = (o: Outline, p: Platform, reader: Reader | null): Classify => {
    const ns = o.ns;
    const own = (name: string, top: number, at: number): Shape => defShape(ownDef(o, name, top, at, false));

    /** `alias/f`, `a.b/f`, interop's `Math/abs`. */
    const qualified = (alias: string, name: string, top: number, at: number): Shape => {
        if (o.unaliased || (o.aliased && !ns?.aliases.has(alias))) return "unknown";
        if (alias === ns?.name) return own(name, top, at);
        const target = targetOf(ns, alias);
        const whole = target === alias && !CORE_NS.has(target) && !libraryOf(target);
        // Interop (`Math/abs`, `js/console.log`): its arguments are code.
        if (whole && !DEFINES.has(name) && (target === "js" || /^[A-Z]/.test(lastPart(target)))) return "call";
        return target === "" || (whole && !ns?.requires.includes(target)) ? "unknown" : headShape(target, name, p, reader);
    };

    /** What the first `:refer :all` that gives the name gives; null where none does. A namespace no file read shows may hold any macro. */
    const referredWhole = (name: string): Shape | null => (ns?.referAll ?? []).reduce<Shape | null>((found, ra) => found ?? referredBy(ra.ns, originalName(ra, name)), null);
    /** Null when it gives nothing of the name. */
    const referredBy = (from: string, original: string | null): Shape | null => {
        if (original === null) return null;
        const lib = CORE_NS.has(from) ? CORE_MACROS : libraryOf(from);
        const shape = lib?.get(original);
        if (shape !== undefined) return libShape(shape);
        const pub = (lib ? [] : (reader?.defsOf(from, original) ?? null))?.filter((d) => !d.private);
        if (!pub) return "unknown";
        if (pub.length === 0) return null;
        return pub.length === 1 ? defShape(pub[0]) : "unknown";
    };

    const bare = (name: string, top: number, at: number): Shape => {
        const shape = SPECIAL.get(name) ?? DEFINES.get(name)?.[1];
        if (shape) return shape;
        // A `comment` form never runs, whatever the file may refer, unless the file defines or refers its own.
        if (name === "comment" && !o.defs.has(name) && !ns?.refers.has(name)) return "comment";
        if (o.open || o.maybe.has(name)) return "unknown";
        if (o.defs.has(name)) return own(name, top, at);
        const r = ns?.refers.get(name);
        if (r) return r.macro ? "macro" : headShape(r.ns, r.name, p, reader);
        const whole = referredWhole(name);
        if (whole) return whole;
        const core = coreName(ns, name);
        return o.openRefers || core === null ? "unknown" : (CORE_MACROS.get(core) ?? "call");
    };

    return (s: Sym, top: number, at: number): Shape => (s.ns === null ? bare(s.name, top, at) : qualified(s.ns, s.name, top, at));
};
