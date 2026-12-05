/**
 * Asked again after each round: each changed C file's build files; every place its includes may resolve to, so the
 * resolver knows which one exists; and for a call to a name a header declares, the `.c` file beside the header
 * (`rax.h`'s `rax.c`), where C code usually defines it. Nothing enforces that convention: a definition links only once
 * a file read holds it, and no other defines it.
 */

import type { RulesFile } from "../../engine/rule-table.ts";
import type { ModuleContext } from "../../engine/pack.ts";
import { reachable } from "../../core/lists.ts";
import { dirOf } from "../../core/paths.ts";
import { child, nodesWhere, textOf } from "../../engine/syntax.ts";
import { memoize, uniq } from "../../../vendor/es-toolkit.ts";
import { folderBuild, type BuildCache, type FolderBuild } from "./build.ts";
import { NO_SEARCH, resolveInclude, type Resolved } from "./includes.ts";
import { headerNameOf, readPreproc, type Include } from "./preproc.ts";
import { reserved } from "./reserved.ts";
import { C_SOURCE } from "./resolver/reads.ts";

const HEADER = /\.(?:h|hh|hpp|hxx|inc|def)$/i;

const calledNames = (f: RulesFile): Set<string> => {
    const t = f.flat;
    const callees = nodesWhere(t, (n) => t.type[n] === "call_expression").map((n) => child(t, n, "function"));
    return new Set(callees.filter((c) => c >= 0 && t.type[c] === "identifier").map((c) => textOf(t, c)));
};

const definedNames = (f: RulesFile): string[] => f.units.filter((u) => u.kind === "function").map((u) => u.name);

export const cWants = (files: readonly RulesFile[], ctx: ModuleContext, changed: (path: string) => boolean): string[] => {
    const known = new Set(ctx.known);
    const exists = (p: string): boolean | undefined => (known.has(p) ? true : ctx.exists(p));
    const builds = new Map<string, FolderBuild>();
    // This round's only: what a build file reads depends on the files known, which grow each round.
    const cache: BuildCache = new Map();
    const folder = memoize((dir: string) => folderBuild(dir, ctx.text, exists, cache), { cache: builds });
    /** For a computed include (`#include RAX_MALLOC_INCLUDE`): the paths each definition of the macro writes. */
    const valuesOf = (name: string): Pick<Include, "spec" | "angle">[] => {
        const texts = [...known].map((p) => ctx.text(p)).filter((t): t is string => t !== undefined && /#\s*define/.test(t) && t.includes(name));
        const macros = [...texts.flatMap((t) => readPreproc(t).macros), ...[...builds.values()].flatMap((b) => b.defines)];
        return macros.flatMap((m) => {
            const v = m.name === name && !m.params ? headerNameOf(m.body.trim()) : null;
            return v?.whole ? [{ spec: v.spec, angle: v.angle }] : [];
        });
    };
    const specsOf = (i: Include): Pick<Include, "spec" | "angle">[] => {
        if (i.spec) return [i];
        return i.macro ? valuesOf(i.macro) : [];
    };
    /** Until its build files are read, an include is looked for in the includer's own folder alone. */
    const closure = (main: string): { reached: string[]; asked: string[] } => {
        const b = folder(dirOf(main));
        const search = b.pending.length > 0 ? NO_SEARCH : b.search;
        const includesOf = memoize((path: string): Resolved[] => {
            const text = ctx.text(path);
            if (text === undefined) return [];
            return readPreproc(text).includes.flatMap(specsOf).map((inc) => resolveInclude(path, inc.spec, inc.angle, exists, search));
        });
        const reached = reachable([main], (path) => includesOf(path).flatMap((r) => (r.kind === "file" ? [r.path] : [])));
        const pending = reached.flatMap((path) => includesOf(path).flatMap((r) => (r.kind === "pending" ? r.paths : [])));
        return { reached, asked: [...b.pending, ...pending] };
    };
    const changedC = files.filter((f) => C_SOURCE.test(f.path) && changed(f.path));
    const walks = changedC.map((f) => closure(f.path));
    // A name the C library may own, or one the calling file defines itself, needs no other definition read.
    const called = new Set(
        changedC.flatMap((f) => {
            const own = new Set(definedNames(f));
            return [...calledNames(f)].filter((n) => !reserved(n) && !own.has(n));
        })
    );
    const defined = new Set(changedC.flatMap(definedNames));
    const byPath = new Map(files.map((f) => [f.path, f]));
    /** For a header declaring a name a changed file calls: its `.c` sibling, and where that is read, unchanged and linked to the change, what it reaches. */
    const siblingAsks = (h: string): string[] => {
        if (!HEADER.test(h)) return [];
        const text = ctx.text(h);
        if (text === undefined || !(text.match(/[A-Za-z_]\w*(?=\s*\()/g) ?? []).some((n) => called.has(n))) return [];
        const sibling = h.replace(/\.[^./]+$/, ".c");
        const e = exists(sibling);
        const asked = e === undefined ? [sibling] : [];
        const g = e ? byPath.get(sibling) : undefined;
        if (!g || changed(sibling)) return asked;
        const linked = definedNames(g).some((n) => called.has(n)) || [...calledNames(g)].some((n) => defined.has(n));
        return linked ? [...asked, ...closure(sibling).asked] : asked;
    };
    const reached = new Set(walks.flatMap((w) => w.reached));
    const asked = [...walks.flatMap((w) => w.asked), ...[...reached].flatMap(siblingAsks)];
    return uniq(asked).filter((p) => !known.has(p));
};
