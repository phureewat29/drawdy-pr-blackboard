import { groupToMap, pushTo } from "../../../core/maps.ts";
import { dirOf } from "../../../core/paths.ts";
import { memoize } from "../../../../vendor/es-toolkit.ts";
import { reacher } from "../expand.ts";
import { resolveInclude } from "../includes.ts";
import { stripComments } from "../../../core/text.ts";
import { type Branch, definitionKey, headerNameOf, type Include, type Macro } from "../preproc.ts";
import { definesMacros, reserved, systemMacro } from "../reserved.ts";
import { C_PARSED, C_SOURCE, SOURCE, type Reads } from "./reads.ts";

/** Where something sits in a translation unit: the offsets of the includes leading to its file, then its own. */
export type Key = number[];
export const cmp = (a: Key, b: Key): number => {
    const i = a.findIndex((x, k) => k < b.length && x !== b[k]);
    return i < 0 ? a.length - b.length : a[i] - b[i];
};
const between = (k: Key, a: Key, b: Key): boolean => {
    const [lo, hi] = cmp(a, b) < 0 ? [a, b] : [b, a];
    return cmp(k, lo) > 0 && cmp(k, hi) < 0;
};

/** `includes`: the branches each include on the way sits in, the first in the unit's own file; `skippable`: its include guard, or an includer's, may be defined by what the reads can't see. */
export type TuFile = { path: string; key: Key; includes: Branch[][]; skippable?: true };
/** A unit: its files; the includes that don't resolve; those taken for a library's only by their branch (`lenient`); the headers outside the repository it names, or may (`unknown`: found nowhere). */
type Tu = { files: TuFile[]; unread: Key[]; lenient: Key[]; outside: { key: Key; spec: string; lenient?: true; unknown?: true }[] };
/** `names`: those its directives define, undefine or make weak; `defs`: the macros its files and build files define. */
type Visible = { names: Set<string>; defs: Map<string, Macro[]> };

/** Whether a reserved include guard (`_UTIL_H_`) may be a system header's own, as `<util.h>` or `<sys/util.h>` names it. */
const guardsAlike = (guard: string, spec: string): boolean => {
    const core = guard.replace(/^_+|_+$/g, "").replace(/_+(?:H|INCLUDED|H_INCLUDED)$/i, "").toLowerCase();
    const own = spec.replace(/\.h$/i, "").replace(/[/.-]/g, "_").toLowerCase();
    return core === own || own.endsWith(`_${core}`) || core.endsWith(`_${own}`);
};

const ownCondition = (b: Branch): string => b.conds.split("\n")[b.index];
/** The macro each `&&` term of a branch's condition needs defined, `A && defined(B)`; "" for any other term. */
const conditionWords = (b: Branch): string[] => ownCondition(b).split("&&").map((c) => /^(?:defined\((\w+)\)|(\w+))$/.exec(c)?.slice(1).find(Boolean) ?? "");

/**
 * How often `settle` reads the units again. Each round may reach one more header only an include reaches: the tests'
 * longest chain takes one round and the corpus's C units none, so six is an assumption, room for chains no test holds.
 */
const INCLUDE_ROUNDS = 6;

export type Tus = ReturnType<typeof createTus>;

export const createTus = (r: Reads) => {
    const { pre, text, exists, buildOf, folderOf } = r;
    const macros = new Map<string, Macro[]>();
    const lookupAll = (name: string): Macro[] | undefined => macros.get(name);
    const reachAll = reacher(lookupAll);

    /**
     * For a computed include, the path each definition read of its macro writes (null where one writes something
     * else). Where no file read defines the macro, the command line may, with any header: null; unless the include
     * sits in a branch only a macro no file read defines opens (`#ifdef LUA_USER_H` / `#include LUA_USER_H`) and every
     * source of the unit's definitions is known (`seen`: nothing unread before it, no open build): only the command line
     * could open it, so it is out of reach.
     */
    const computed = (inc: Include, branches: readonly Branch[], seen: boolean): ({ spec: string; angle: boolean } | null)[] => {
        if (inc.spec) return [{ spec: inc.spec, angle: inc.angle }];
        if (!inc.macro) return [null];
        const defs = macros.get(inc.macro) ?? [];
        if (defs.length === 0) {
            const needsUndefined = (b: Branch) => ownCondition(b) !== "else" && conditionWords(b).some((m) => /^[A-Za-z_]/.test(m) && !macros.has(m));
            return seen && branches.some(needsUndefined) ? [] : [null];
        }
        return defs.map((m) => {
            // A body holds no comment: the preprocessor's read blanks them, and a `-D` writes none.
            const v = headerNameOf(m.body.trim());
            return m.params || !v?.whole ? null : { spec: v.spec, angle: v.angle };
        });
    };

    const tus = new Map<string, Tu>();
    const tuOf = memoize((path: string): Tu => {
        const build = buildOf(path);
        const out: Tu = { files: [], unread: [], lenient: [], outside: [] };
        const seen = new Set([path]);
        // The macros defined before each include, in the order the preprocessor reads: an include guard among them skips its header.
        const defined = new Set(build.defines.map((m) => m.name));
        // A header the build has the compiler read first (`-include`): unread, before every line.
        out.unread.push(...build.forced.map((): Key => [-1]));
        const include = (file: string, target: { spec: string; angle: boolean } | null, key: Key, branches: Branch[], chain: Branch[][], skippable: boolean): void => {
            if (!target) {
                out.unread.push(key);
                return;
            }
            // An angle include found nowhere in a branch is taken for a platform's or a library's only where build files gave the unit's include folders.
            const found = resolveInclude(file, target.spec, target.angle, exists, build.search, branches.length > 0);
            if (found.kind === "system") return outside(key, target.spec, found.lenient);
            if (found.kind === "unknown" || found.kind === "pending") {
                out.outside.push({ key, spec: target.spec, unknown: true });
                out.unread.push(key);
                return;
            }
            const body = text(found.path);
            // Not read, or a symbolic link, whose blob is the path it points to.
            if (body === undefined || /^[\w./+-]+\s*$/.test(body)) {
                out.unread.push(key);
                return;
            }
            if (seen.has(found.path)) return;
            const guard = pre(found.path).guard;
            if (guard && defined.has(guard)) {
                out.unread.push(key);
                return;
            }
            seen.add(found.path);
            const held = [...chain, branches];
            // A guard a header the reads can't resolve may define (one before; a system header, where the guard is its own reserved name, `_UTIL_H`), or the build may: the header may be skipped, and what it includes.
            const skip = skippable || (!!guard && (out.unread.length > 0 || build.open || (reserved(guard) && out.outside.some((o) => guardsAlike(guard, o.spec)))));
            out.files.push({ path: found.path, key, includes: held, ...(skip ? { skippable: true as const } : {}) });
            visit(found.path, key, held, skip);
        };
        const outside = (key: Key, spec: string, lenient?: true): void => {
            out.outside.push({ key, spec, ...(lenient ? { lenient } : {}) });
            if (lenient) out.lenient.push(key);
        };
        const visit = (file: string, prefix: Key, chain: Branch[][], skippable: boolean): void => {
            const p = pre(file);
            const includes = new Map(p.includes.map((i) => [i.start, i]));
            // hot path: the preprocessor's reading order, depth first: each directive changes what the next include reads (the macros defined, the guards, what is unread so far), which reachable's breadth first can't keep.
            for (const d of p.directives) {
                if (d.name === "define") defined.add(/^[A-Za-z_]\w*/.exec(d.rest)?.[0] ?? "");
                const inc = includes.get(d.start);
                if (!inc) continue;
                const branches = p.branchesAt(inc.start);
                if (branches.some((b) => b.dead)) continue;
                const key = [...prefix, inc.start];
                computed(inc, branches, out.unread.length === 0 && !build.open).forEach((target) => include(file, target, key, branches, chain, skippable));
            }
        };
        visit(path, [], [], false);
        return out;
    }, { cache: tus });

    // Every macro the texts read define, in C and C++ files, in what C files include, and in build files: a specifier macro's every definition is read.
    const scanned = new Set<string>();
    const scan = (path: string) => {
        if (scanned.has(path)) return;
        scanned.add(path);
        pre(path).macros.forEach((m) => pushTo(macros, m.name, { ...m, file: path }));
    };
    const builtDirs = new Set<string>();
    const fromBuilds = new Set<string>();
    const scanBuild = (path: string) => {
        const dir = dirOf(path);
        if (!C_SOURCE.test(path) || builtDirs.has(dir)) return;
        builtDirs.add(dir);
        folderOf(dir).defines.forEach((m) => {
            const key = definitionKey(m);
            if (fromBuilds.has(key)) return;
            fromBuilds.add(key);
            pushTo(macros, m.name, m);
        });
    };
    r.read.forEach((path) => {
        if (SOURCE.test(path)) scan(path);
        scanBuild(path);
    });
    /** A header only an include reaches (no source pattern names it) may define a macro a computed include names: the units are read again while a round turns up a new file. */
    const settle = (round: number): void => {
        const before = scanned.size;
        // Each unit is read with what the units before it scanned.
        r.files.filter((f) => C_PARSED.test(f.path)).forEach((f) => tuOf(f.path).files.forEach((tf) => scan(tf.path)));
        if (scanned.size === before) return;
        tus.clear();
        if (round + 1 < INCLUDE_ROUNDS) settle(round + 1);
    };
    settle(0);

    const tuMacros = memoize((path: string): Visible => {
        const files = [path, ...tuOf(path).files.map((x) => x.path)].map(pre);
        const built = buildOf(path).defines;
        return {
            names: new Set([...files.flatMap((p) => [...p.macroNames]), ...built.map((m) => m.name)]),
            defs: groupToMap([...files.flatMap((p) => p.macros), ...built], (m) => m.name),
        };
    });
    const reachOf = memoize((path: string) => reacher((m) => tuMacros(path).defs.get(m)));

    /**
     * The file a C file includes first, before any code or other directive: through it, a header the reads can't
     * resolve (a generated `curl_config.h`) is read the same way at the start of every unit that starts with it and
     * searches the same folders with the same macros.
     */
    const firstInclude = memoize((path: string): string => {
        const p = pre(path);
        const [d] = p.directives;
        const [inc] = p.includes;
        if (!d || d.name !== "include" || !inc || inc.start !== d.start) return "";
        if (stripComments((text(path) ?? "").slice(0, d.start)).trim() !== "") return "";
        const found = resolveInclude(path, inc.spec, inc.angle, exists, buildOf(path).search);
        return found.kind === "file" && text(found.path) !== undefined ? `${found.path}\n${buildOf(path).key}` : "";
    });
    /** Whether every unresolved include of a unit before a place comes through its first include, `first`. */
    const unreadOnlyThrough = (path: string, before: Key, first: string): boolean => {
        const unread = tuOf(path).unread.filter((k) => cmp(k, before) < 0);
        if (unread.length === 0) return true;
        if (!first || firstInclude(path) !== first) return false;
        const at = pre(path).includes[0].start;
        return unread.every((k) => k.length > 1 && k[0] === at);
    };
    const unreadBetween = (path: string, a: Key, b: Key): boolean => tuOf(path).unread.some((k) => between(k, a, b));

    /**
     * The headers outside the repository a unit includes that may make a name a macro: one a branch says is a
     * library's (`lenient`) may pull in more. An include found nowhere may be the repository's own header (the unit's
     * unread ones): the rules for those apply instead.
     */
    const macroHeaders = memoize((path: string) => tuOf(path).outside.filter((x) => !x.unknown && definesMacros(x.spec, !!x.lenient)));
    const systemMacros = memoize((path: string) => memoize((name: string): boolean => macroHeaders(path).some((x) => systemMacro(x.spec, name, !!x.lenient))));
    const systemMacroName = (path: string, name: string): boolean => systemMacros(path)(name);
    const systemMacroBetween = (path: string, name: string, a: Key, b: Key): boolean => macroHeaders(path).some((x) => between(x.key, a, b) && systemMacro(x.spec, name, !!x.lenient));

    return { lookupAll, reachAll, tuOf, tuMacros, reachOf, firstInclude, unreadOnlyThrough, unreadBetween, systemMacroName, systemMacroBetween };
};
