import { dirOf, fileName, inDir, normalize } from "../../../core/paths.ts";
import { closingParen } from "../../../core/text.ts";
import { isString } from "../../../../vendor/es-toolkit.ts";
import { flagsIn } from "./flags.ts";
import { type Bound, CHARS_CAP, depthsAfter, type FileBuild, finish, INCLUDE_ROUNDS, joinParts, type Part, readingOf, relativeTo } from "./file-build.ts";
import { chosenIn, type Source, sourcesIn, targetPiece } from "./sources.ts";

/**
 * All a Makefile's lines may expand to: past it, the unit's macros are open. An assumption: read with no cap, ESP-IDF
 * v6.0.3's largest Makefile expands to 236,751 characters.
 */
const EXPANDED_CAP = 1 << 20;
/**
 * How many values deep a reference is expanded: one in a value past it stays as written. An assumption: read with no
 * cap, ESP-IDF v6.0.3's Makefiles nest six at most.
 */
const EXPANSION_DEPTH = 6;

/** An assignment: its variable, its kind (`+=`, `?=`, `:=`, `::=`), its value. */
const ASSIGNMENT = /^\s*(?:override\s+|export\s+)?([A-Za-z_][\w.-]*)\s*(\+|\?|::|:)?=\s*(.*)$/;
const SPLICES = /\\\r?\n/g;
/** A Make variable's reference: `$(NAME)`, `${NAME}`, and a substitution reference (`$(SRCS:.c=.o)`, `$(SRCS:%.c=%.o)`). */
const MAKE_REF = /\$[({]([A-Za-z_][\w.-]*)(?::([^=)}]*)=([^)}]*))?[)}]/g;
/** The variables that place a source or a folder (`$(srcdir)/io.c`): read as where they are, not as a choice. */
const PLACES = /^(?:CMAKE_CURRENT_SOURCE_DIR|CMAKE_CURRENT_LIST_DIR|CMAKE_CURRENT_BINARY_DIR|CMAKE_SOURCE_DIR|CMAKE_BINARY_DIR|PROJECT_SOURCE_DIR|PROJECT_BINARY_DIR|srcdir|abs_srcdir|top_srcdir|abs_top_srcdir|builddir|abs_builddir|top_builddir|abs_top_builddir|CURDIR)$/;
/** A C++ compiler: as the C compiler, it compiles every C file as C++. */
const CXX_COMPILER = /(?:^|[\s/])[\w.-]*(?:g|clang|c)\+\+(?:[-\d.]*)?(?:\s|$)|\$[({]CXX[)}]/;
/** Functions that build words: a definition they make (`$(addprefix -D,…)`) has no name the board can place. */
const WORD_FUNCTIONS = /\$\((?:addprefix|addsuffix|patsubst|subst|foreach|call|eval|value|shell|join|file|let)\s/g;
/** The including file's own folder, as GNU make names it. */
const MAKEFILE_DIR = /\$\(dir \$\(lastword \$\(MAKEFILE_LIST\)\)\)\/?/g;
const INCLUDE_LINE = /^\s*(?:-?include|sinclude)\s+(.*)$/;
const INCLUDE_DIRECTIVE = /^\s*(?:-?include|sinclude)\s/;
const INCLUDE_FLAG = /(?:^|\s)(-I|-iquote|-isystem)\s*([^\s'"]+)/g;
const OPENS_BRANCH = /^\s*(?:ifeq|ifneq|ifdef|ifndef)\b|^\s*if\s+!?\w+\s*$/;
const CLOSES_BRANCH = /^\s*endif\b/;

/** Flags for aclocal, the linker, libraries and other languages' tools name no include folder. */
const compiles = (l: string) => !/^\s*(?:override\s+|export\s+)?(?:ACLOCAL_AMFLAGS|\w*LDFLAGS|\w*LIBADD|\w*LDADD|\w*LIBS|\w*PERL\w*|\w*PYTHON\w*)\s*[+?:]*=/.test(l);

/** Whether a text makes a definition or a header read first with a function that builds words. One that picks among flags written elsewhere (`$(filter -DX,$(CFLAGS))`) makes none. */
const madeByFunction = (text: string): boolean =>
    [...text.matchAll(WORD_FUNCTIONS)].some((m) => {
        const end = closingParen(text, m.index);
        return /(?:^|[\s,%'"])(?:-D|-U|\/D|-include|-imacros)/.test(text.slice(m.index, end < 0 ? text.length : end + 1));
    });

/** A substitution reference's words: `.c=.o` replaces each word's ending, `%.c=%.o` its pattern. */
const substituted = (text: string, from: string, to: string) => {
    const pattern = from.includes("%") ? from : `%${from}`;
    const pre = pattern.slice(0, pattern.indexOf("%"));
    const post = pattern.slice(pattern.indexOf("%") + 1);
    const replaced = (w: string) => {
        if (w.length < pre.length + post.length || !w.startsWith(pre) || !w.endsWith(post)) return w;
        const stem = w.slice(pre.length, w.length - post.length);
        if (to.includes("%")) return to.replace("%", stem);
        return from.includes("%") ? to : `${stem}${to}`;
    };
    return text.split(/\s+/).filter(Boolean).map(replaced).join(" ");
};

const referenced = (ref: RegExpExecArray, value: string): string => {
    if (ref[2] === undefined) return value;
    // A substitution reference over words a function makes (`$(addprefix …)`) stays as written: the words aren't known.
    return /\$[({]/.test(value) ? ref[0] : substituted(value, ref[2], ref[3]);
};

/**
 * A text with the variables it names expanded, EXPANSION_DEPTH deep, each once: an expansion past CHARS_CAP characters, or a
 * file's past EXPANDED_CAP all told, stops there and meets `bound`. One no file read sets stays as written.
 */
const makeExpander = (vars: ReadonlyMap<string, string>, bound: Bound) => {
    const made = { values: new Map<string, string>(), chars: 0 };
    const valueAt = (name: string, raw: string, depth: number): string => {
        const key = `${name}\n${depth}`;
        const hit = made.values.get(key);
        if (hit !== undefined) return hit;
        const value = expand(raw, depth + 1);
        made.values.set(key, value);
        return value;
    };
    const expand = (s: string, depth: number): string => {
        if (depth > EXPANSION_DEPTH || !s.includes("$")) return s;
        let out = "";
        let at = 0;
        // hot path: a one-pass scanner over a text's references that stops at CHARS_CAP; every line of every Makefile read passes through it
        for (const m of s.matchAll(MAKE_REF)) {
            out += s.slice(at, m.index);
            at = m.index + m[0].length;
            const raw = vars.get(m[1]);
            if (raw === undefined) {
                out += m[0];
                continue;
            }
            out += referenced(m, valueAt(m[1], raw, depth));
            if (out.length > CHARS_CAP) {
                bound.hit = true;
                return out.slice(0, CHARS_CAP);
            }
        }
        return out + s.slice(at);
    };
    return (s: string): string => {
        if (bound.hit) return s;
        const out = expand(s, 0);
        made.chars += out.length;
        if (made.chars > EXPANDED_CAP) bound.hit = true;
        return out;
    };
};

const OPENER: Readonly<Record<string, string>> = { ")": "(", "}": "{" };

/**
 * A line up to its comment, as GNU make reads it: from the first `#` no variable reference or function call holds
 * (make reads those literally), `\#` outside them a `#`. A recipe line, a tab first, is the shell's: kept whole.
 */
const uncomment = (line: string): string => {
    if (line.startsWith("\t") || !line.includes("#")) return line;
    const closers: string[] = [];
    let out = "";
    // hot path: a one-pass character scanner, the references still open its state; every line of every Makefile read with a `#` passes through it
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        const next = line[i + 1] ?? "";
        const top = closers.at(-1);
        if (c === "\\" && next === "#" && top === undefined) {
            out += "#";
            i++;
            continue;
        }
        // An escaped character, and `$$`, a dollar sign: neither opens nor ends anything.
        if (c === "\\" || (c === "$" && next === "$")) {
            out += c + next;
            i++;
            continue;
        }
        if (c === "$" && (next === "(" || next === "{")) {
            closers.push(next === "(" ? ")" : "}");
            out += c + next;
            i++;
            continue;
        }
        if (top === undefined && c === "#") return out;
        if (c === top) closers.pop();
        if (top !== undefined && c === OPENER[top]) closers.push(top);
        out += c;
    }
    return out;
};

/** Each variable's last value, and each value written, in order. */
type Assigned = { vars: Map<string, string>; written: { name: string; value: string }[] };

/** A line applied after those before it: `?=` where unset, `+=` appended, a recipe line (the shell's) not. */
const assignLine = (state: Assigned, l: string): Assigned => {
    const m = !l.startsWith("\t") && ASSIGNMENT.exec(l);
    if (!m) return state;
    const [, name, op, raw] = m;
    if (op === "?" && state.vars.has(name)) return state;
    const value = raw.trim();
    const had = state.vars.get(name);
    state.vars.set(name, op === "+" && had !== undefined ? `${had} ${value}` : value);
    state.written.push({ name, value });
    return state;
};

const assigned = (lines: readonly string[], start: Iterable<readonly [string, string]> = []): Assigned => lines.reduce(assignLine, { vars: new Map(start), written: [] });

/** An include directive's files, its variables expanded; `$` where past the bound. Dependency files the build writes, which hold rules and no flags, are left out. */
const makeInclude = (line: string, vars: ReadonlyMap<string, string>): string[] | null => {
    const d = !line.startsWith("\t") && INCLUDE_LINE.exec(uncomment(line));
    if (!d) return null;
    const bound: Bound = { hit: false };
    const words = makeExpander(vars, bound)(d[1].replace(MAKEFILE_DIR, "./"));
    if (bound.hit) return ["$"];
    return words
        .replace(/\$\(wildcard\s+((?:[^()]|\([^()]*\))*)\)/g, " $1 ")
        .split(/\s+/)
        .filter((w) => w && !/[*?[]|\$\((?:patsubst|addsuffix|subst|basename|foreach)\b|DEP|\.(?:d|dep|deps|P|Po|Plo)\)?$|(?:^|\/)\.?depend$/i.test(w));
};

/**
 * A Makefile's text with the fragments it includes read in where it includes them (in a conditional's branch, the
 * fragment is), INCLUDE_ROUNDS deep. `open` where one's name can't be placed, optional or not, or the chain runs deeper; one the
 * repository doesn't hold is configure's (`auto/config.mk`), as out of reach as the command line.
 */
const withFragments = (path: string, text: string, read: (path: string) => string | null | undefined): { body: string; open: boolean } => {
    const dir = dirOf(path);
    const seen = new Set([path]);
    const placed = (inc: string) => (inc.includes("$") || inc.includes("@") ? null : normalize(inDir(dir, inc)));
    const unread = (inc: string) => {
        const at = placed(inc);
        return at === null || !seen.has(at);
    };
    /** A fragment an include line names, read once: its text; null where its name can't be placed, undefined where it adds nothing. */
    const fragment = (inc: string): string | null | undefined => {
        const at = placed(inc);
        if (at === null) return null;
        if (seen.has(at)) return undefined;
        seen.add(at);
        const it = read(at);
        return typeof it === "string" ? it.replace(MAKEFILE_DIR, `${relativeTo(dir, dirOf(at))}/`) : undefined;
    };
    const inlined = (body: string, round: number, open: boolean): { body: string; open: boolean } => {
        const lines = body.replace(SPLICES, " ").split(/\r?\n/);
        const vars = assigned(lines.map(uncomment)).vars;
        const includes = lines.map((line) => makeInclude(line, vars));
        if (round === INCLUDE_ROUNDS) return { body: lines.map((line, i) => (includes[i] ? "" : line)).join("\n"), open: open || includes.some((incs) => incs?.some(unread)) };
        const read = includes.map((incs) => incs?.map(fragment));
        const parts = read.flatMap((r) => r ?? []);
        const next = lines.map((line, i) => read[i]?.filter(isString).join("\n") ?? line).join("\n");
        const opened = open || parts.includes(null);
        return parts.some(isString) ? inlined(next, round + 1, opened) : { body: next, open: opened };
    };
    return inlined(text, 0, false);
};

const variablesIn = (lines: readonly string[], dir: string): { vars: Map<string, string>; cxx: boolean } => {
    const root = relativeTo(dir, "");
    // A build folder is read as the source folder it mirrors: in a build in the source tree it is that folder; out of it, it holds only what the build writes.
    const folders = [["srcdir", "."], ["abs_srcdir", "."], ["top_srcdir", root], ["abs_top_srcdir", root], ["CURDIR", "."], ["top_builddir", root], ["abs_top_builddir", root], ["builddir", "."], ["abs_builddir", "."]] as const;
    const { vars, written } = assigned(lines.filter(compiles), folders);
    return { vars, cxx: written.some(({ name, value }) => /^(?:CC|HOSTCC)$/.test(name) && CXX_COMPILER.test(value)) };
};

export const readMake = (path: string, text: string, read: (path: string) => string | null | undefined): FileBuild => {
    const fragments = withFragments(path, text, read);
    const { dir, body, bound, keep } = readingOf(path, fragments.body);
    const lines = body.split("\n").map(uncomment);
    const { vars, cxx } = variablesIn(lines, dir);
    const expand = makeExpander(vars, bound);
    /** Whether a variable places a name: one of PLACES, or a folder the file sets. */
    const places = (v: string) => {
        if (PLACES.test(v)) return true;
        const value = vars.get(v);
        return value !== undefined && /^\.{0,2}(?:\/[\w.-]+)*$|^[\w.-]+\//.test(value) && /[./]/.test(value);
    };
    /** A name with only the variables that place it expanded (`$(srcdir)/io.c`); any other stays a choice (`tls_$(TLS).c`). */
    const located = (s: string) => s.replace(/\$[({]([A-Za-z_][\w.-]*)[)}]/g, (all, v: string) => (places(v) ? expand(vars.get(v) ?? all) : all));
    const folders = lines.filter(compiles).flatMap((l) => [...expand(l).matchAll(INCLUDE_FLAG)].map((m) => keep(m[2], m[1] === "-isystem")));
    const automake = /(?:^|\/)Makefile\.am$/.test(path);
    const recipeAfter = (i: number) => lines[i + 1]?.startsWith("\t") ?? false;
    /** Whether a rule's target is a program or a library (`app`, `libfoo.a`, `$(PROG)`), not an object, a header or a source. */
    const linked = (t: string) => {
        const base = fileName(expand(t));
        return /\$[({]/.test(base) || !/\.\w+$/.test(base) || /\.(?:a|so|la|dylib|dll|exe|lib|wasm|js|elf|bin|out)(?:\.\d+)*$/.test(base);
    };
    /** A C file a rule with a recipe makes, or one automake builds, cleans or doesn't ship. */
    const writtenBy = (l: string, i: number): Source[] => {
        if (l.startsWith("\t")) return [];
        const made = /^([^\s:=#][^:=#]*?)\s*::?(?!=)([^;]*)(;?)/.exec(l);
        const ruled = made && (made[3] || recipeAfter(i)) ? made[1].trim().split(/\s+/).filter((t) => /\.c$/.test(t)) : [];
        const listed = /^\s*(?:BUILT_SOURCES|CLEANFILES|DISTCLEANFILES|MOSTLYCLEANFILES|MAINTAINERCLEANFILES|nodist_\w+_SOURCES)\s*\+?=\s*(.*)$/.exec(l);
        return [...ruled.flatMap((t) => sourcesIn(located(t), dir, false)), ...(listed ? sourcesIn(located(listed[1]), dir, false) : [])];
    };
    const generated = lines.flatMap(writtenBy);
    // Targets a rule names that no file is made for (`.PHONY: all o`).
    const phony = new Set(lines.flatMap((l) => /^\.PHONY\s*:(.*)$/.exec(l)?.[1].trim().split(/\s+/) ?? []));
    /** The program or library a line makes or links, with its sources: automake's `app_SOURCES` (`extra`: one some builds pick), a rule that links objects, automake's `LDADD`. */
    const targetIn = (l: string, i: number, extra: boolean): Part[] => {
        const am = automake ? /^\s*(?:nodist_|dist_)?([A-Za-z_]\w*)_SOURCES\s*\+?=\s*(.*)$/.exec(l) : null;
        // A rule, its prerequisites holding no `=` but in a substitution reference (`$(SRCS:.c=.o)`): not a target's variable.
        const ruled = /^([\w.$(){}/-]+)\s*:(?!=)\s*(.*)$/.exec(l);
        const rule = ruled && !/=/.test(ruled[2].replace(/\$[({][^)}]*[)}]/g, "")) ? ruled : null;
        // A rule makes a program where it links objects with a recipe, and no `.PHONY` names it (lua's `o: $(ALL_O)` makes none).
        const program = !am && rule && !/^\./.test(rule[1]) && !phony.has(rule[1]) && /\.(?:o|c)\b/.test(expand(rule[2])) && linked(rule[1]) && recipeAfter(i);
        const libs = automake ? /^\s*([A-Za-z_]\w*)_(?:LDADD|LIBADD)\s*\+?=\s*(.*)$/.exec(l) : null;
        const named = am && am[1] !== "BUILT" && !extra ? { name: am[1], list: am[2] } : null;
        const ruleMakes = program ? { name: expand(rule[1]), list: rule[2] } : null;
        const adds = named ?? ruleMakes ?? (libs ? { name: libs[1], list: "" } : null);
        if (!adds) return [];
        // What else a program links: a library a rule of the file makes (`$(CORE_T)`), automake's `LDADD`.
        const all = expand(adds.list);
        const words = [...all.split(/\s+/), ...(libs ? expand(libs[2]).split(/\s+/) : [])];
        const uses = words.filter((w) => w && !/\.(?:c|o|lo|obj|h)$/.test(w)).map((w) => (automake ? w.replace(/[^\w]/g, "_") : w));
        return [{ targets: [targetPiece(adds.name, path, { sources: sourcesIn(all, dir, false), uses })] }];
    };
    /** The flags a line writes (`e`, its variables expanded). */
    const flagsOf = (l: string, e: string, recipe: boolean): Part => {
        const flags = flagsIn(e, path);
        // A function that makes a flag as written (`$(addprefix -D,…)`), not one handed flags another line sets (`$(strip $(CFLAGS))`).
        const unplaced = flags.openDefines || madeByFunction(l);
        // A recipe's `-x c++` compiles C as C++ where it compiles C files (named, or a rule's `$<`).
        const asCxx = flags.cxx === "all" && (!recipe || /\.c(?![\w+])|\$[<^?]/.test(e));
        return { ...flags, openDefines: unplaced, cxx: asCxx ? "all" : [] };
    };
    const depths = depthsAfter(
        lines.map((l) => (l.startsWith("\t") ? "" : l)),
        OPENS_BRANCH,
        CLOSES_BRANCH
    );
    const ruleParts = (l: string, i: number): Part[] => {
        // A variable's value in a branch is the branch's, wherever it is used; a list a variable names (Kbuild's `obj-$(CONFIG_X) += x.o`) is a branch too, as automake's sources some builds pick (`EXTRA_app_SOURCES`) are.
        const kbuild = /^\s*[\w.-]*\$[({][^)}]*[)}][\w.$(){}-]*\s*[+:?]?=/.test(l);
        const extra = automake && /^\s*EXTRA_\w+_SOURCES\s*\+?=/.test(l);
        const named = sourcesIn(located(l), dir, depths[i] > 0 || kbuild || extra);
        const chosen = /^\s*(?:override\s+|export\s+)?[A-Za-z_][\w.-]*\s*\?=(.*)$/.exec(l);
        return [{ sources: [...named, ...(chosen ? chosenIn(located(chosen[1]), dir) : [])] }, ...targetIn(l, i, extra)];
    };
    const lineParts = (l: string, i: number): Part[] => {
        const recipe = l.startsWith("\t");
        if (!recipe && INCLUDE_DIRECTIVE.test(l)) return [];
        const e = expand(l);
        return [...(recipe ? [] : ruleParts(l, i)), ...(compiles(l) ? [flagsOf(l, e, recipe)] : [])];
    };
    const written = lines.flatMap((l, i) => (bound.hit ? [] : lineParts(l, i)));
    return finish(joinParts([{ openDefines: fragments.open, cxx: cxx ? "all" : [] }, ...folders, ...written]), bound, generated);
};
