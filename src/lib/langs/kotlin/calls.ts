import type { Files } from "./files.ts";
import type { Levels } from "./levels.ts";
import { UNKNOWN, type Members } from "./members.ts";
import type { At, Callee, Core, Frame, KClass, KDecl, KFile, Level, Resolved } from "./model.ts";
import type { NameSources } from "./name-sources.ts";
import { nameOf, navOf, type Call } from "./nodes.ts";
import { importsOf, isClass } from "./outline.ts";
import { argsOf, type Args, type Overloads } from "./overloads.ts";
import { localNames } from "./scopes.ts";
import { STD_ANY_EXT, STD_TOP } from "./stdlib.ts";
import type { TypeSystem } from "./type-system.ts";

/** What an enum class itself holds, before its companion's members. */
const ENUM_STATICS: ReadonlySet<string> = new Set(["values", "valueOf", "entries"]);

export const createCalls = (fx: Files, types: TypeSystem, mb: Members, levels: Levels, ov: Overloads, names: Pick<NameSources, "receiversHold" | "noPropsImported">, core: Pick<Core, "framesAt" | "typeOf" | "mayCast" | "thisMayCast">) => {
    const { framesAt, typeOf, mayCast, thisMayCast } = core;
    const { receiversHold, noPropsImported } = names;
    const { extensionLevels, fileLevels, callCands, nestedCtorLevel, outerNestedLevels } = levels;
    const { membersNamed } = mb;

    const resolveCall = (f: KFile, call: Call): Resolved | null => {
        const c = call.callee;
        if (f.t.type[c] === "identifier") return resolveBareCall(f, c, nameOf(f.t, c), call);
        const nav = navOf(f.t, c);
        return nav && nav.op !== "::" ? resolveMemberCall(f, nav.receiver, nav.op, nameOf(f.t, nav.name), call) : null;
    };

    /** For its lambda's receiver: a function read, or a standard library function proven to be the one. */
    const calleeOf = (f: KFile, call: Call): Callee | "unknown" => {
        const r = resolveCall(f, call);
        if (r) return { kind: "decl", decl: r.decl };
        const t = f.t;
        const c = call.callee;
        if (t.type[c] === "identifier") {
            const name = nameOf(t, c);
            return stdBare(f, c, name) ? { kind: "std", name, receiver: -1 } : "unknown";
        }
        const nav = navOf(t, c);
        if (!nav || nav.op === "::") return "unknown";
        const name = nameOf(t, nav.name);
        return stdMember(f, nav.receiver, name) ? { kind: "std", name, receiver: nav.receiver } : "unknown";
    };

    /** Whether a bare name surely is the default imports' (no local, receiver, import, package or star import may hold it). */
    const stdBare = (f: KFile, n: number, name: string): boolean =>
        (STD_TOP.has(name) || STD_ANY_EXT.has(name)) &&
        !localNames(f.t, n).has(name) &&
        !thisMayCast(f, n) &&
        framesAt(f, n).every((fr) => fr.ty !== "unknown" && (fr.ty.k === "class" ? membersNamed(fr.ty.c, name)?.length === 0 : fr.ty.k !== "param")) &&
        fx.noFileDeclaration(f, name);

    const stdMember = (f: KFile, recv: number, name: string): boolean => {
        if (!STD_ANY_EXT.has(name)) return false;
        const rt = typeOf(f, recv);
        return rt?.k === "class" && membersNamed(rt.c, name)?.length === 0 && fx.noFileDeclaration(f, name);
    };

    /** A nested classifier of the companion's class, which comes before the companion's members. */
    const nestedCompetes = (comp: KClass, name: string): boolean => {
        if (!comp.d.owner) return false;
        const owner = fx.classOf(comp.d.owner);
        const nested = owner ? types.staticNested(owner, name, null) : null;
        return !nested || nested.length > 0;
    };

    const linked = (f: KFile, k: KDecl | null): Resolved | null => {
        if (!k || !fx.linkable(f, k)) return null;
        const cls = fx.ctorClass(k);
        return cls ? { decl: k, cls } : { decl: k };
    };

    const receiverLevels = (f: KFile, n: number, name: string, frames: readonly Frame[], marked: ReadonlySet<string>): Level[] => {
        const [fr, ...outer] = frames;
        if (!fr) return [];
        // A receiver of a default-import type or a type parameter: its members aren't listed. A nullable one (`fun A?.g()`, an `A?.()` lambda) takes no member call: the name goes on to what's past it.
        if (fr.ty === "unknown" || fr.ty.k !== "class" || fr.ty.nullable || (fr.kind === "companion" && nestedCompetes(fr.ty.c, name)) || mayCast(f, n, "this")) return [UNKNOWN];
        // A DSL marker an inner receiver shares hides this receiver's members.
        const markers = types.markersOf(fr.ty.c);
        if ([...markers].some((m) => marked.has(m))) return [UNKNOWN];
        // Inside a class, its own nested classes and its companion's are called by name before the file's.
        return [
            mb.memberLevel(fr.ty.c, name, { f, n, viaThis: true }),
            ...extensionLevels(f, name, fr.ty.c, { f, n, viaThis: false }),
            nestedCtorLevel(fr.ty.c, name, { f, n, viaThis: true }),
            ...receiverLevels(f, n, name, outer, new Set([...marked, ...markers])),
        ];
    };

    const resolveBareCall = (f: KFile, n: number, name: string, call: Call): Resolved | null => {
        if (localNames(f.t, n).has(name)) return null;
        // Classes around that aren't receivers here (outer classes of a nested one) still lend their nested classes.
        const levels = [...receiverLevels(f, n, name, framesAt(f, n), new Set()), ...outerNestedLevels(f, n, name), ...fileLevels(f, name, { f, n, viaThis: false })];
        return linked(f, ov.pick(f, argsOf(f.t, call), levels));
    };

    /** null without a companion, undefined for a hidden one. */
    const staticHolder = (q: KClass): KClass | null | undefined => {
        if (q.d.kind === "object" || q.d.kind === "companion") return q;
        return q.d.companion ? fx.classOf(q.d.companion) : null;
    };

    const resolveStaticCall = (f: KFile, q: KClass, recv: number, name: string, args: Args): Resolved | null => {
        if (q.d.kind === "enum" && ENUM_STATICS.has(name)) return null;
        const at: At = { f, n: recv, viaThis: false };
        const nested = types.nestedNamed(q, name, at);
        if (nested === null) return null;
        const nestedLevels = nested.length > 0 ? [callCands(nested, at)] : [];
        const holder = staticHolder(q);
        if (holder === undefined || (!holder && q.d.kind === "enum")) return null;
        if (!holder) return linked(f, ov.pick(f, args, nestedLevels));
        if (nested.length > 0 && membersNamed(holder, name)?.length !== 0) return null;
        return linked(f, ov.pick(f, args, [...nestedLevels, mb.memberLevel(holder, name, at), ...extensionLevels(f, name, holder, at)]));
    };

    const resolveMemberCall = (f: KFile, recv: number, op: string, name: string, call: Call): Resolved | null => {
        const t = f.t;
        const args = argsOf(t, call);
        const q = qualifierClass(f, recv);
        if (q === "unknown") return null;
        if (q) return resolveStaticCall(f, q, recv, name, args);
        const rt = typeOf(f, recv);
        // A nullable receiver read with `.` takes an extension of a nullable type, or a smart cast made it not null.
        if (!rt || rt.k !== "class" || (rt.nullable && op === ".")) return null;
        if (t.type[recv] === "identifier" && mayCast(f, recv, nameOf(t, recv))) return null;
        return linked(f, ov.pick(f, args, [mb.memberLevel(rt.c, name, { f, n: recv, viaThis: t.type[recv] === "this_expression" }), ...extensionLevels(f, name, rt.c, { f, n: recv, viaThis: false })]));
    };

    /**
     * The class a receiver names as a qualifier (`Foo` in `Foo.bar()`), null when it's a value, or "unknown" when it
     * may be either. A name is a value first: a local, a property of a receiver, of the file; else a class.
     */
    const qualifierClass = (f: KFile, recv: number): KClass | null | "unknown" => {
        const t = f.t;
        if (t.type[recv] === "identifier") return namedQualifier(f, recv);
        const nav = navOf(t, recv);
        if (!nav || nav.op !== "." || !/^[A-Z]/.test(nameOf(t, nav.name))) return null;
        const outer = qualifierClass(f, nav.receiver);
        if (outer === null) return t.type[nav.receiver] === "identifier" ? "unknown" : null;
        if (outer === "unknown") return "unknown";
        const nested = types.nestedNamed(outer, nameOf(t, nav.name), { f, n: nav.name, viaThis: false });
        return nested?.length === 1 ? nested[0] : "unknown";
    };
    const namedQualifier = (f: KFile, recv: number): KClass | null | "unknown" => {
        const name = nameOf(f.t, recv);
        if (!/^[A-Z]/.test(name)) return null;
        if (localNames(f.t, recv).has(name) || thisMayCast(f, recv)) return "unknown";
        if (!receiversHold(f, recv, name, (ms) => ms.every((m) => isClass(m.d)))) return "unknown";
        if (fx.doubted(f.o.pkg, name) || fx.topNamed(f.o.pkg, name).some((k) => k.d.kind === "prop")) return "unknown";
        // An extension property of the name on a receiver around comes before any class (`val Box.Color`), an import's or a star import's too.
        if (framesAt(f, recv).length > 0 && !noPropsImported(f, name)) return "unknown";
        const found = types.lookupClassifier(f, recv, name);
        const c = found ? fx.platformClass(f, found) : null;
        if (!c) return "unknown";
        // A class the star imports bring loses to a value of the name they bring (a value is read first at each level).
        const byStar = !c.d.owner && c.f.o.pkg !== f.o.pkg && importsOf(f.o, name).length === 0;
        return byStar && starValueMayWin(f, name) ? "unknown" : c;
    };
    const starValueMayWin = (f: KFile, name: string): boolean => {
        const star = fx.starInfo(f, name);
        return !star || star.decls.some((k) => k.d.kind === "prop");
    };

    return { resolveCall, calleeOf, qualifierClass, resolveBareCall, resolveMemberCall };
};
