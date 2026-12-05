import { ancestorOfType } from "../../engine/syntax.ts";
import type { Files } from "./files.ts";
import type { Hierarchy } from "./hierarchy.ts";
import { mapAllOrNull } from "../../core/lists.ts";
import type { At, KClass, KDecl } from "./model.ts";
import { CLASS_LIKE, within } from "./nodes.ts";
import type { ClassDecl } from "./outline.ts";
import { gradleRootOf } from "./roots.ts";

type Access = "yes" | "no" | "unknown";

type Modifier = "private" | "protected" | "internal";
/** In the order they rule: a declaration can't carry two, but a misread one may. */
const MODIFIERS: readonly Modifier[] = ["private", "protected", "internal"];

export const createVisibility = (fx: Files, { ancestry }: Hierarchy) => {
    /**
     * Whether code at a place may use a declaration: a private member inside its class (a companion's in the class
     * around it), a private top-level one in its file; a protected member through `this` in a subclass; an internal one
     * in its module ("unknown" in another: a friend module may see it). A constructor goes by its class.
     */
    const access = (at: At, k: KDecl): Access => {
        const a = accessNow(at, k, k.d.kind === "ctor" ? (fx.ctorClass(k)?.d ?? null) : k.d.owner);
        return a === "no" && at.f.unhides ? "unknown" : a;
    };
    const accessNow = (at: At, k: KDecl, owner: ClassDecl | null): Access => {
        const modifier = MODIFIERS.find((m) => k.d.mods.has(m));
        return modifier ? BY_MODIFIER[modifier](at, k, owner) : "yes";
    };

    const BY_MODIFIER: Readonly<Record<Modifier, (at: At, k: KDecl, owner: ClassDecl | null) => Access>> = {
        private: (at, k, owner) => {
            if (!owner) return k.f === at.f ? "yes" : "no";
            if (k.f !== at.f) return "no";
            return within(at.f.t, at.n, owner.node) || (owner.kind === "companion" && !!owner.owner && within(at.f.t, at.n, owner.owner.node)) ? "yes" : "no";
        },
        protected: (at, k, owner) => {
            if (!owner) return "unknown";
            // A companion's protected member is its class's: seen in that class's subclasses.
            const holder = owner.kind === "companion" && owner.owner ? owner.owner : owner;
            if (k.f === at.f && within(at.f.t, at.n, holder.node)) return "yes";
            return at.viaThis ? subclassAround(at, fx.classOf(holder), at.n) : "unknown";
        },
        internal: (at, k) => {
            const a = gradleRootOf(at.f.path);
            const b = gradleRootOf(k.f.path);
            return a && b && a.module === b.module ? "yes" : "unknown";
        },
    };

    const subclassAround = (at: At, of: KClass | undefined, x: number): Access => {
        const around = ancestorOfType(at.f.t, x, CLASS_LIKE);
        if (around < 0) return "no";
        const c = fx.classAt(at.f, around);
        const a = c ? ancestry(c) : null;
        if (!a || !of) return "unknown";
        return a.includes(of) ? "yes" : subclassAround(at, of, around);
    };

    /** Declarations a place may use, and those whose visibility there is unknown. */
    const split = (at: At, ks: readonly KDecl[]): { ok: KDecl[]; hidden: KDecl[] } => {
        const verdicts = ks.map((k) => ({ k, a: access(at, k) }));
        return { ok: verdicts.filter((v) => v.a === "yes").map((v) => v.k), hidden: verdicts.filter((v) => v.a === "unknown").map((v) => v.k) };
    };

    /** Null when one's visibility there is unknown. */
    const usableBy = <K extends KDecl>(at: At, ks: readonly K[]): K[] | null => {
        const verdicts = mapAllOrNull(ks, (k) => {
            const a = access(at, k);
            return a === "unknown" ? null : { k, a };
        });
        return verdicts && verdicts.filter((v) => v.a === "yes").map((v) => v.k);
    };

    return { access, split, usableBy };
};

export type Visibility = ReturnType<typeof createVisibility>;
