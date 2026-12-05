import { cycleScope } from "../../core/memo.ts";
import type { RulesFile } from "../../engine/rule-table.ts";
import type { ModuleContext } from "../../engine/pack.ts";
import { createCalls } from "./calls.ts";
import { createCasts } from "./casts.ts";
import { createContracts } from "./contracts.ts";
import { indexFiles } from "./files.ts";
import { createFrames } from "./frames.ts";
import { createLevels } from "./levels.ts";
import { createMembers } from "./members.ts";
import type { Core } from "./model.ts";
import { createNameSources } from "./name-sources.ts";
import { createOverloads } from "./overloads.ts";
import { createSites } from "./sites.ts";
import { createTypeSystem } from "./type-system.ts";
import { createValues } from "./values.ts";

/**
 * Kotlin's names where the files read prove them (the spec's "Scopes and identifiers" and "Overload resolution",
 * checked against kotlinc 2.4). A bare name is looked up through levels, innermost first: locals, each implicit
 * receiver, then the file's imports, package, star imports and default imports; a call takes the first level with a
 * candidate that applies. So a link needs every level before its target's known to hold none, and its target to
 * surely apply or be the chain's only candidate.
 */
export const kotlinProgram = (files: readonly RulesFile[], ctx: ModuleContext) => {
    const fx = indexFiles(files, ctx);
    // One for the caches that read one another across the resolver's cycles.
    const memos = cycleScope();
    const types = createTypeSystem(fx, memos);
    const mb = createMembers(types);
    // The factories below may store `core`'s functions but never call them while they are built: each forwards to a factory built later.
    const core: Core = {
        framesAt: (f, n) => frames.framesAt(f, n),
        typeOf: (f, e) => values.typeOf(f, e),
        resolveCall: (f, call) => calls.resolveCall(f, call),
        calleeOf: (f, call) => calls.calleeOf(f, call),
        qualifierClass: (f, recv) => calls.qualifierClass(f, recv),
        companionInvokes: (c, at) => levels.companionInvokes(c, at),
        mayCast: (f, n, name) => casts.mayCast(f, n, name),
        thisMayCast: (f, n) => casts.thisMayCast(f, n),
    };
    const frames = createFrames(fx, types, core, memos);
    const values = createValues(types, mb, core, memos);
    const ov = createOverloads(fx, types, core);
    const names = createNameSources(fx, types, mb, ov, core);
    const levels = createLevels(fx, types, mb, names, core);
    const casts = createCasts(fx, createContracts(fx, types, mb, ov, names, core, memos), core, memos);
    const calls = createCalls(fx, types, mb, levels, ov, names, core);
    return createSites(fx, types, ov, calls);
};
