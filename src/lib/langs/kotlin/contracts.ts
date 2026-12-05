import { once } from "../../../vendor/es-toolkit.ts";
import { childOfType, namedChildren } from "../../engine/syntax.ts";
import { wordSet } from "../../core/text.ts";
import type { CycleScope } from "../../core/memo.ts";
import type { Files } from "./files.ts";
import { JAVA_ONLY, LIB_CASTERS, LIB_NAMES, LIB_STARS } from "./library.ts";
import { localCall } from "./local-calls.ts";
import { ctorCands, type Members } from "./members.ts";
import type { Core, Frame, KClass, KFile } from "./model.ts";
import type { NameSources } from "./name-sources.ts";
import { callOf, innermostCode, nameOf, navOf, opCallOf, unwrap, type Call, type Nav } from "./nodes.ts";
import { importsOf, isClass, type Import } from "./outline.ts";
import { argsOf, type Args, type Overloads } from "./overloads.ts";
import { localNames } from "./scopes.ts";
import { STD_ANY_EXT, STD_CLASSES, STD_TOP } from "./stdlib.ts";
import type { TypeSystem } from "./type-system.ts";

/** Kotlin libraries that declare no contract: assertk (checked at its source). */
const CONTRACT_FREE = /^assertk(\.|$)/;

/** The standard library's operator and infix functions, none with a contract. */
const STD_OPS: ReadonlySet<string> = wordSet("and component1 component2 component3 component4 component5 contains contentDeepEquals contentEquals dec downTo inc intersect iterator matches not or rangeTo rangeUntil shl shr step subtract then thenDescending to unaryMinus unaryPlus union until ushr xor zip");

export const createContracts = (fx: Files, types: TypeSystem, mb: Members, ov: Overloads, names: NameSources, core: Pick<Core, "framesAt" | "calleeOf" | "typeOf" | "qualifierClass" | "companionInvokes">, { perKey }: CycleScope) => {
    const { framesAt, calleeOf, typeOf, qualifierClass, companionInvokes } = core;
    const { receiversHold, receiversFree, framesKnown, valuesFree, declaredRead, sourcesRead, extRead, declaredAround, propsKnown } = names;
    const { membersNamed } = mb;
    const { casters } = fx;

    /** Unless a call is proven to be a function read without a contract, or the standard library's (whose contracts imply only nullability or pass a Boolean through), it may imply a type (`returns(true) implies (x is T)`). */
    const castByCall = perKey(true, (f: KFile, x: number): boolean => castByCallNow(f, x));
    const castByCallNow = (f: KFile, x: number): boolean => {
        const call = callOf(f.t, x);
        if (call) return callMayCast(f, call);
        const op = opCallOf(f.t, x);
        if (op) return !opFree(f, x, op.name, op.recv);
        const nav = navOf(f.t, x);
        if (nav) return !propFree(f, x, nav);
        return readScope(f, x) !== -1;
    };
    const callMayCast = (f: KFile, call: Call): boolean => {
        const target = calleeOf(f, call);
        if (target !== "unknown") return target.kind === "decl" && casters.has(target.decl.d.name);
        const bare = f.t.type[call.callee] === "identifier" ? call.callee : -1;
        return !(bare >= 0 && contractFree(f, bare, nameOf(f.t, bare), argsOf(f.t, call)));
    };

    /**
     * Whether a bare call surely calls what has no contract: a local; a known library's function; a Java method
     * imported by name (`java.`, `javax.`, JUnit, AssertJ, Guava, Hamcrest: Kotlin contracts can't be written in them)
     * when no receiver around may answer before it; a function read that may apply when every source of the name is
     * read; or a constructor.
     */
    const contractFree = (f: KFile, n: number, name: string, args: Args): boolean => {
        const local = localCall(ov, f, n, name, args);
        if (local === null || casters.has(name) || LIB_CASTERS.has(name)) return false;
        if (local === "sure" || libBare(f, n, name)) return true;
        const explicit = importsOf(f.o, name);
        if (explicit.length > 0 && explicit.every((i) => JAVA_ONLY.test(i.path.join(".")) || CONTRACT_FREE.test(i.path.join("."))) && receiversFree(f, n, name)) return true;
        // No value of the name to invoke instead: the call is one of those read, or the standard library's.
        if ((local === "maybe" || declaredRead(f, n, name, explicit, args)) && sourcesRead(f, n, name, explicit) && valuesFree(f, n, name, explicit)) return true;
        return /^[A-Z]/.test(name) && ctorFree(f, n, name, args, explicit);
    };

    const ctorFree = (f: KFile, n: number, name: string, args: Args, explicit: Import[]): boolean => {
        if (!receiversHold(f, n, name, (ms) => ms.every((x) => isClass(x.d)))) return false;
        if (STD_TOP.has(name) || fx.doubted(f.o.pkg, name) || fx.topSeen(f, f.o.pkg, name).some((k) => !isClass(k.d))) return false;
        if (explicit.some((i) => fx.importTargets(f, i.path)?.some((k) => !isClass(k.d)) ?? !/^javax?\./.test(i.path.join(".")))) return false;
        // A class read: a constructor of it that may apply, and no companion `invoke`.
        const ctor = (x: KClass) => !companionInvokes(x, { f, n, viaThis: false }) && (ctorCands(x) ?? []).some((k) => ov.verdictOf(f, args, k) !== "no");
        const c = types.lookupClassifier(f, n, name);
        // A class of the package or an import comes before the star imports, which can't hold another candidate then.
        if (c && (c.d.owner || c.f.o.pkg === f.o.pkg || explicit.length > 0)) return ctor(c);
        const star = fx.starInfo(f, name);
        if (!star || star.decls.some((k) => !isClass(k.d))) return false;
        if (c) return ctor(c);
        // A class of the default imports or one a Java import names.
        return (STD_CLASSES.has(name) && !types.shadowedStd(f, n, name)) || explicit.some((i) => /^javax?\./.test(i.path.join(".")));
    };

    /** A known library's function (LIB_NAMES) implies no type without type arguments: imported by name or by a star, with nothing of the name around, in the package or in another star import. */
    const libBare = (f: KFile, n: number, name: string): boolean => {
        if (!LIB_NAMES.has(name) || LIB_CASTERS.has(name) || localNames(f.t, n).has(name)) return false;
        const explicit = importsOf(f.o, name);
        if (explicit.some((i) => i.alias !== null || !LIB_STARS.has(i.path.slice(0, -1).join(".")))) return false;
        const stars = f.o.imports.filter((i) => i.star);
        if (explicit.length === 0 && !stars.some((i) => LIB_STARS.has(i.path.join(".")))) return false;
        if (!receiversHold(f, n, name, (ms) => ms.length === 0)) return false;
        // An extension of the name in the package or a star import would come first, through a receiver around.
        if (fx.doubted(f.o.pkg, name) || fx.topSeen(f, f.o.pkg, name).length > 0) return false;
        return stars.every((i) => {
            const pkg = i.path.join(".");
            return LIB_STARS.has(pkg) || (fx.pkgRead(pkg) && !fx.doubted(pkg, name) && fx.topNamed(pkg, name).length === 0);
        });
    };

    /**
     * Whether an operator's or an infix function's call surely calls what has no contract: the receiver's type is
     * known (its members come first), a candidate is known, and every source of an extension is read. `component`:
     * each `componentN` a destructuring declaration calls.
     */
    const opFree = (f: KFile, n: number, name: string, recv: number): boolean => {
        if (name === "component") return namedChildren(f.t, childOfType(f.t, n, "multi_variable_declaration")).every((_, i) => opFree(f, n, `component${i + 1}`, recv));
        if (casters.has(name) || LIB_CASTERS.has(name)) return false;
        const rt = typeOf(f, recv);
        if (!rt || rt.k === "param") return false;
        const explicit = importsOf(f.o, name);
        const local = localNames(f.t, n).has(name) || extRead(f, n, name, explicit, "fun");
        if (rt.k !== "class") return (local || STD_OPS.has(name)) && sourcesRead(f, n, name, explicit);
        const m = membersNamed(rt.c, name);
        // A data class's own `componentN`, one per property of its constructor.
        if (m === null) return rt.c.d.mods.has("data") && /^component\d+$/.test(name) && Number(name.slice(9)) <= (rt.c.d.ctors[0]?.params.length ?? 0);
        // Of the standard library's, only `to` takes any receiver.
        return (local || m.some((k) => k.d.kind === "fun") || name === "to") && sourcesRead(f, n, name, explicit);
    };

    /** Whether reading or setting `x.p` calls no accessor with a contract; a qualifier (`Foo.BAR`) reaches a static one. */
    const propFree = (f: KFile, x: number, nav: Nav): boolean => {
        const name = nameOf(f.t, nav.name);
        if (casters.has(name)) return false;
        // `!x.p` read as `(!x).p`: x's.
        const recv = unwrap(f.t, nav.receiver);
        const q = qualifierClass(f, recv);
        if (q !== null) return q !== "unknown";
        const rt = typeOf(f, recv);
        if (!rt || rt.k !== "class") return false;
        const m = mb.propMember(rt.c, name);
        if (m !== false) return m === true;
        // A receiver around may hold a member extension property of the name.
        return (extRead(f, x, name, importsOf(f.o, name), "prop") || STD_ANY_EXT.has(name)) && framesKnown(f, x, name) && propsKnown(f, name);
    };

    /** Null when a receiver's members aren't known; the standard library's and known libraries' have no property with a contract. */
    const memberProp = (fr: Frame, name: string): boolean | null => {
        if (fr.ty === "unknown" || fr.ty.k === "param") return null;
        return fr.ty.k === "class" ? mb.propMember(fr.ty.c, name) : false;
    };

    /**
     * Where reading or setting a property by its name alone may cast a receiver around through an accessor with a
     * contract: -1 nowhere (a local, a class's name, a member property of the first receiver with one of the name); else
     * the code of the outermost receiver it may reach (a lambda's for a lambda's receiver, the function's for another).
     */
    const readScope = perKey(0, (f: KFile, x: number): number => readScopeNow(f, x));
    const readScopeNow = (f: KFile, x: number): number => {
        const t = f.t;
        const name = nameOf(t, x);
        const frames = framesAt(f, x);
        if (frames.length === 0 || localNames(t, x).has(name)) return -1;
        const q = /^[A-Z]/.test(name) ? qualifierClass(f, x) : null;
        if (q && q !== "unknown") return -1;
        const whole = Math.max(0, innermostCode(t, x));
        const codeOf = (fr: Frame) => (fr.kind === "lambda" ? fr.node : whole);
        const known = once(() => propsKnown(f, name));
        const reach = (rest: readonly Frame[], scope: number): number => {
            const [fr, ...outer] = rest;
            // A name nothing read declares where it's read: a file not read may declare it, an extension property on any receiver around.
            if (!fr) return declaredAround(f, x, name) ? scope : codeOf(frames[frames.length - 1]);
            const m = memberProp(fr, name);
            if (m === true) return scope;
            // Its members aren't known, or an extension property from a source not known may take it.
            return reach(outer, m === null || !known() ? codeOf(fr) : scope);
        };
        return reach(frames, -1);
    };

    return { castByCall, readScope };
};

export type Contracts = ReturnType<typeof createContracts>;
