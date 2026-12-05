import { ancestorOfType } from "../../engine/syntax.ts";
import type { Files } from "./files.ts";
import { ctorCands, UNKNOWN, type Members } from "./members.ts";
import { mapAllOrNull } from "../../core/lists.ts";
import type { At, Core, KClass, KDecl, KFile, Level, Verdict } from "./model.ts";
import type { NameSources } from "./name-sources.ts";
import { CLASS_LIKE, placeIn } from "./nodes.ts";
import { isClass, type Decl } from "./outline.ts";
import { localNames } from "./scopes.ts";
import { STD_ANY_EXT, STD_CLASSES, STD_TOP } from "./stdlib.ts";
import type { TypeSystem } from "./type-system.ts";

export const createLevels = (fx: Files, types: TypeSystem, mb: Members, { receiversHold }: Pick<NameSources, "receiversHold">, core: Pick<Core, "thisMayCast">) => {
    const { thisMayCast } = core;
    const { membersNamed } = mb;

    /** Whether `Foo(…)` may call `invoke` on Foo's companion: a member `invoke` (its own, a supertype's, unknown ones) or an extension one the call sees. */
    const companionInvokes = (c: KClass, at: At): boolean => {
        if (!c.d.companion) return false;
        const comp = fx.classOf(c.d.companion);
        if (!comp) return true;
        const inv = membersNamed(comp, "invoke");
        if (!inv || inv.length > 0) return true;
        return extensionLevels(at.f, "invoke", comp, at).some((L) => L.unknown || L.weak || L.cands.length > 0 || (L.hidden?.length ?? 0) > 0);
    };

    /**
     * The extensions of a name a receiver of a class may take, level by level after its members: explicit imports, the
     * package, star imports, the default imports. A member extension of a class around, or one the default imports
     * give any receiver, makes the lookup unknown.
     */
    const extensionLevels = (f: KFile, name: string, recv: KClass, at: At): Level[] => {
        // Before the file's extensions: a local of the name (`fun A.ext()` in a block, a value of an extension function type), and the implicit receivers' member extensions, inherited ones too.
        if (STD_ANY_EXT.has(name) || localNames(f.t, at.n).has(name) || thisMayCast(f, at.n)) return [UNKNOWN];
        if (!receiversHold(f, at.n, name, (ms) => !ms.some((m) => m.d.receiver >= 0 || m.d.kind === "prop"))) return [UNKNOWN];
        const level = (ks: readonly KDecl[]): Level => {
            const fits = ks
                .filter((k) => k.d.receiver >= 0 && (k.d.kind === "fun" || k.d.kind === "prop"))
                .map((k) => ({ k, v: types.extensionFit(k, recv) }))
                .filter((x) => x.v !== "no");
            const { ok, hidden } = types.split(at, fits.map((x) => x.k));
            // A property of the name may be invoked with the receiver: an extension property, or one of an extension function type.
            const weak = ok.some((k) => k.d.kind === "prop") || ks.some((k) => k.d.kind === "prop" && k.d.receiver < 0);
            return { cands: ok.filter((k) => k.d.kind === "fun"), fit: new Map<Decl, Verdict>(fits.map((x) => [x.k.d, x.v])), hidden, weak };
        };
        const imported = fx.importedDecls(f, name);
        if (imported === null) return [UNKNOWN];
        const importLevels = imported.length > 0 ? [level(imported)] : [];
        if (fx.doubted(f.o.pkg, name)) return [...importLevels, UNKNOWN];
        const known = [...importLevels, level(fx.topSeen(f, f.o.pkg, name))];
        const star = fx.starInfo(f, name);
        // A known library's extensions take library types alone: a class with a library supertype may be one.
        if (star === null || (star.lib && types.libTypes(recv))) return [...known, UNKNOWN];
        // A file that reaches what it can't see (`@Suppress("INVISIBLE_MEMBER")`) may take the standard library's internal extensions.
        return [...known, level(star.decls), ...(f.unhides ? [UNKNOWN] : [])];
    };

    /** Explicit imports, the package, star imports, the default imports. */
    const fileLevels = (f: KFile, name: string, at: At): Level[] => {
        const imported = fx.importedDecls(f, name);
        if (imported === null) return [UNKNOWN];
        const importLevels = imported.length > 0 ? [callCands(imported, at)] : [];
        if (fx.doubted(f.o.pkg, name)) return [...importLevels, UNKNOWN];
        const pkgLevel = callCands(fx.topSeen(f, f.o.pkg, name), at);
        const star = fx.starInfo(f, name);
        const starred = star?.decls ?? [];
        return [
            ...importLevels,
            pkgLevel,
            ...(star === null ? [UNKNOWN] : []),
            ...(starred.length > 0 ? [callCands(starred, at)] : []),
            // The default imports' public names; any name in a file that reaches internal ones.
            ...(STD_TOP.has(name) || STD_CLASSES.has(name) || f.unhides ? [UNKNOWN] : []),
        ];
    };

    /** What one declaration gives a call by its name; null when it makes the level unknown. */
    const callPart = (k: KDecl, at: At): { cands: readonly KDecl[]; weak: boolean } | null => {
        // An extension needs a receiver here: an implicit one (another level), or none.
        if (k.d.kind === "fun") return { cands: k.d.receiver < 0 ? [k] : [], weak: false };
        if (k.d.kind === "alias") return null;
        // A property of the name may be invoked.
        if (!isClass(k.d)) return { cands: [], weak: k.d.kind === "prop" && types.access(at, k) !== "no" };
        // A hidden class (`DeprecationLevel.HIDDEN`) has no class read: unknown.
        const c = fx.classOf(k.d);
        const cs = c ? ctorCands(c) : null;
        if (!c || cs === null || companionInvokes(c, at)) return null;
        const a = types.access(at, k);
        if (a === "unknown") return null;
        return { cands: a === "yes" ? cs : [], weak: false };
    };

    const callCands = (ks: readonly KDecl[], at: At): Level => {
        const parts = mapAllOrNull(ks, (k) => callPart(k, at));
        if (parts === null) return UNKNOWN;
        const { ok, hidden } = types.split(at, parts.flatMap((p) => p.cands));
        return { cands: ok, hidden, weak: parts.some((p) => p.weak) };
    };

    const nestedCtorLevel = (c: KClass, name: string, at: At): Level => {
        const nested = types.staticNested(c, name, at);
        if (nested === null) return UNKNOWN;
        return nested.length === 0 ? { cands: [] } : callCands(nested, at);
    };

    const outerNestedLevels = (f: KFile, n: number, name: string): Level[] => {
        const above = (below: number): Level[] => {
            const x = ancestorOfType(f.t, below, CLASS_LIKE);
            if (x < 0) return [];
            if (placeIn(f.t, x, n) === "header") return above(x);
            const c = fx.classAt(f, x);
            // An object literal or an enum entry around.
            if (!c) return [UNKNOWN];
            return [nestedCtorLevel(c, name, { f, n, viaThis: true }), ...above(x)];
        };
        return above(n);
    };

    return { companionInvokes, extensionLevels, fileLevels, callCands, nestedCtorLevel, outerNestedLevels };
};

export type Levels = ReturnType<typeof createLevels>;
