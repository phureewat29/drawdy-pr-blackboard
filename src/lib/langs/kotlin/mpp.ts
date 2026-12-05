/** Kotlin Multiplatform: which of an `expect` declaration and its `actual`s code in a file names. */

import type { KClass, KDecl, KFile } from "./model.ts";
import type { Decl } from "./outline.ts";
import { commonSet, gradleRootOf } from "./roots.ts";
import type { Tables } from "./tables.ts";

type Mpp = "expect" | "actual";

const ownersOf = (d: Decl): Decl[] => [d, ...(d.owner ? ownersOf(d.owner) : [])];

/** `expect` when the declaration or any class around it is, else `actual` when one is. */
const mppAround = (d: Decl): Mpp | null => {
    const chain = ownersOf(d);
    if (chain.some((x) => x.mods.has("expect"))) return "expect";
    return chain.some((x) => x.mods.has("actual")) ? "actual" : null;
};

export const createMpp = ({ byFqn }: Tables, ctorClass: (k: KDecl) => KClass | null) => {
    /** A constructor goes by its class. */
    const declOf = (k: KDecl): Decl | null => (k.d.kind === "ctor" ? (ctorClass(k)?.d ?? null) : k.d);

    /** The nearest `expect` or `actual` on a declaration or a class around it. */
    const mppOf = (k: KDecl): Mpp | null => {
        const d = declOf(k);
        const marked = d && ownersOf(d).find((x) => x.mods.has("expect") || x.mods.has("actual"));
        if (!marked) return null;
        return marked.mods.has("expect") ? "expect" : "actual";
    };

    /**
     * Whether a declaration may be a link's target from a file: an `expect` one from common code (where calls name
     * it), an `actual` one from its own source set or its test set (where calls name it rather than the `expect`).
     */
    const linkable = (from: KFile, k: KDecl): boolean => {
        const d = declOf(k);
        if (!d) return false;
        const mpp = mppAround(d);
        if (!mpp) return true;
        const a = gradleRootOf(from.path);
        const b = gradleRootOf(k.f.path);
        if (!a || !b) return false;
        if (mpp === "expect") return commonSet(a.set) && commonSet(b.set);
        return a.dir === b.dir || (a.module === b.module && /Test$/.test(a.set) && b.set === a.set.replace(/Test$/, "Main"));
    };

    /** From a platform's code an `expect` class means its one `actual` seen there, else unknown: the actual's members aren't the expect's. */
    const platformClass = (f: KFile, c: KClass): KClass | null => {
        if (mppOf(c) !== "expect") return c;
        const r = gradleRootOf(f.path);
        if (r && commonSet(r.set)) return c;
        const actuals = (byFqn.get(c.fqn) ?? []).filter((x) => x !== c && mppOf(x) === "actual" && linkable(f, x));
        return actuals.length === 1 ? actuals[0] : null;
    };

    return { mppOf, linkable, platformClass };
};
