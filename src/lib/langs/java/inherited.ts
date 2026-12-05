import { MAX_DEPTH } from "../../engine/rule-resolution.ts";
import type { JType } from "./files.ts";
import type { Lib } from "./library.ts";

type Ref = JType | Lib;

/** `complete`: no type not known may hold another. */
export type Hit<T> = { found?: T; complete: boolean };

export const superHits = <H extends { complete: boolean }>(supers: readonly (Ref | null)[], look: (s: Ref) => H): { hits: H[]; complete: boolean } => {
    const known = supers.filter((s) => s !== null);
    const hits = known.map((s) => look(s));
    return { hits, complete: known.length === supers.length && hits.every((h) => h.complete) };
};

type InheritRule<T> = {
    /** Undefined where its supertypes decide. */
    own: (x: Ref, name: string) => Hit<T> | undefined;
    isInherited: (x: Ref, found: T) => boolean;
    same: (a: T, b: T) => boolean;
    ambiguous: T;
};

/** What the type itself says, else the one member its supertypes agree on; a chain deeper than the engine's MAX_DEPTH reads as not known, as a cycle does. */
export const inheritedLookup = <T>(supersOf: (x: Ref) => readonly (Ref | null)[], rule: InheritRule<T>) => {
    const lookup = (x: Ref, name: string, depth = 0): Hit<T> => {
        if (depth > MAX_DEPTH) return { complete: false };
        const own = rule.own(x, name);
        if (own) return own;
        const { hits, complete } = superHits(supersOf(x), (s) => lookup(s, name, depth + 1));
        const found = hits
            .flatMap((h) => (h.found !== undefined && rule.isInherited(x, h.found) ? [h.found] : []))
            .reduce<T | undefined>((one, next) => (one === undefined || rule.same(one, next) ? next : rule.ambiguous), undefined);
        return { ...(found !== undefined ? { found } : {}), complete };
    };
    return lookup;
};
