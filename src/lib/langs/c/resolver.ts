/**
 * The one definition a call names, as the compiler and the linker pick it, proven from the files read: a call links
 * only where nothing the reads can't see may change what it names. Lines come only from calls in `.c` files (`.C` is
 * C++). The target is the first of: a definition in the same file; one in a header the file includes; the one external
 * definition among every file read, in a `.c` file each build compiles as C. Out of reach: macros defined on the
 * command line beyond the build files read, which files the build compiles into which program where no build file
 * read names them, and link-time substitution.
 */

import type { RulesFile, RulesSite } from "../../engine/rule-table.ts";
import { inError } from "../../engine/syntax.ts";
import { named, type ModuleContext, type Resolver, type Unit } from "../../engine/pack.ts";
import { spliced } from "./decls.ts";
import { within, withinAlike } from "./preproc.ts";
import { reserved } from "./reserved.ts";
import { createDeclared, type Found } from "./resolver/declared.ts";
import { createFunctions, enclosingFunction } from "./resolver/functions.ts";
import { createLinkage, type Definition, type Spec } from "./resolver/linkage.ts";
import { createPrograms, platformsOf } from "./resolver/programs.ts";
import { C_SOURCE, createReads } from "./resolver/reads.ts";
import type { Reason } from "./resolver/reasons.ts";
import { cmp, createTus } from "./resolver/tu.ts";

type Call = { f: RulesFile; name: string; at: number };

export const decideCalls = (files: readonly RulesFile[], ctx: ModuleContext) => {
    const reads = createReads(files, ctx);
    const tus = createTus(reads);
    const declared = createDeclared(reads, tus);
    const linkage = createLinkage(reads, tus, declared);
    const programs = createPrograms(reads);
    const functions = createFunctions(reads, tus, declared);
    const { pre, buildOf } = reads;

    /** Why a call can link to nothing, whatever its unit declares. */
    const siteBlock = (f: RulesFile, n: number, name: string): Reason | null => {
        const t = f.flat;
        if (reserved(name)) return "libraryName";
        if (tus.tuMacros(f.path).names.has(name)) return "macroName";
        if (spliced(t.text, t.start[n], t.end[n])) return "spliced";
        if (inError(t, n)) return "inError";
        const fn = enclosingFunction(t, n);
        if (fn < 0 || !f.unitByNode.has(fn)) return "outsideFunction";
        if (functions.declaresOwn(f, fn, name)) return "declaredInFunction";
        const build = buildOf(f.path);
        if (!build.known) return "buildUnread";
        if (build.cxx) return "buildCxx";
        if (build.open) return "buildOpen";
        const p = pre(f.path);
        if (p.unbalanced) return "unbalanced";
        if (p.guard && build.defines.some((m) => m.name === p.guard)) return "guardDefined";
        const at = t.start[n];
        if (p.branchesAt(at).some((b) => b.dead)) return "deadBranch";
        return functions.inFunction(f, fn, at, name);
    };

    /** The call's unit defines the name, in its own file or an included header. */
    const inUnit = ({ f, name, at }: Call, d: Found): Unit | Reason => {
        const unit = declared.unitOf(d.path, d.decl);
        if (!unit) return "noUnit";
        const spec = linkage.specOf(d.decl, f.path);
        if (spec.isInline !== false && spec.isStatic !== true) return "inlineDefinition";
        if (tus.unreadBetween(f.path, [at], d.key)) return "unreadBetween";
        // A system header's macro of the name, included before both, renames call and definition alike.
        if (tus.systemMacroBetween(f.path, name, [at], d.key)) return "systemMacroBetween";
        const p = pre(f.path);
        const branches = p.branchesAt(at);
        if (d.path === f.path) return withinAlike(p, branches, p.branchesAt(d.decl.at), d.decl.at, at, (m) => tus.tuMacros(f.path).defs.get(m)) ? unit : "otherBranch";
        if (cmp(d.key, [at]) >= 0) return "includedAfter";
        if (d.file.skippable) return "skippableHeader";
        if (pre(d.path).branchesAt(d.decl.at).length > 0) return "headerBranch";
        const [top, ...nested] = d.file.includes;
        if (!within(branches, top) || nested.some((b) => b.length > 0)) return "includedInBranch";
        if (spec.isStatic === true) return unit;
        // A header's definition with external linkage is the one only where no other file read defines the name.
        const ext = linkage.externalOf(name);
        return ext?.length === 1 && ext[0].path === d.path ? unit : "headerWithOthers";
    };

    /** Why another C file's one external definition may not be the one the caller's program links. */
    const definitionBlock = (caller: string, g: Definition, first: string, name: string): Reason | null => {
        const gb = buildOf(g.path);
        if (!gb.known) return "definitionBuildUnread";
        if (gb.cxx || gb.open) return "definitionBuildOpen";
        if (programs.builtOnSome(caller, g.path)) return "builtOnSome";
        if (programs.programsDiffer(caller, g.path)) return "programsDiffer";
        if (programs.linkedOnSome(caller, g.path)) return "linkedOnSome";
        if (!tus.unreadOnlyThrough(g.path, [g.decl.at], first)) return "unreadBeforeDefinition";
        if (tus.tuMacros(g.path).names.has(name) || tus.systemMacroName(g.path, name)) return "macroNameAtDefinition";
        const gp = pre(g.path);
        if (gp.guard && gb.defines.some((m) => m.name === gp.guard)) return "definitionSkipped";
        const gs = linkage.specOf(g.decl, g.path);
        if (gs.isInline !== false || g.decl.parenthesized || gs.weak !== false) return "definitionInlineOrWeak";
        if (gp.branchesAt(g.decl.at).length > 0) return "definedInBranch";
        const own = new Set(platformsOf(caller));
        return platformsOf(g.path).some((w) => !own.has(w)) ? "platformFile" : null;
    };

    /** The call's unit only declares the name. */
    const elsewhere = ({ f, name, at }: Call, found: readonly Found[], specs: readonly Spec[]): Unit | Reason => {
        // A system header's macro would rename the call and not the definition.
        if (tus.systemMacroName(f.path, name)) return "systemMacro";
        if (!found.some((x) => cmp(x.key, [at]) < 0)) return "undeclaredBefore";
        if (specs.some((sp) => sp.isStatic !== false)) return "staticUndefined";
        const first = tus.firstInclude(f.path);
        if (!tus.unreadOnlyThrough(f.path, [at], first)) return "unreadBefore";
        const ext = linkage.externalOf(name);
        if (!ext) return "linkageUnknown";
        if (ext.length === 0) return "noDefinition";
        if (ext.length > 1) return "severalDefinitions";
        const [g] = ext;
        if (g.path === f.path || !C_SOURCE.test(g.path)) return "definedInHeader";
        return definitionBlock(f.path, g, first, name) ?? declared.unitOf(g.path, g.decl) ?? "noUnit";
    };

    return (f: RulesFile, s: RulesSite): Unit | Reason => {
        if (!C_SOURCE.test(f.path) || s.ref !== "call") return "notCCall";
        const name = s.name;
        const blocked = siteBlock(f, s.node, name);
        if (blocked) return blocked;
        const { found, doubt } = declared.tuDecls(f.path, name);
        if (doubt) return "declarationInDoubt";
        if (found.some((x) => x.decl.kind !== "function")) return "notFunction";
        const specs = found.map((x) => linkage.specOf(x.decl, f.path));
        if (found.some((x) => x.decl.parenthesized && x.decl.def >= 0) || specs.some((sp) => sp.weak !== false)) return "weakOrAlias";
        const defs = found.filter((x) => x.decl.def >= 0);
        if (defs.length > 1) return "definedTwice";
        const call = { f, name, at: f.flat.start[s.node] };
        return defs.length === 1 ? inUnit(call, defs[0]) : elsewhere(call, found, specs);
    };
};

export const C_FAMILY_RESOLVER: Resolver = {
    program: (files, ctx) => {
        const decide = decideCalls(files, ctx);
        return (f, s) => {
            const u = decide(f, s);
            return named(typeof u === "string" ? null : u, "call");
        };
    },
};
