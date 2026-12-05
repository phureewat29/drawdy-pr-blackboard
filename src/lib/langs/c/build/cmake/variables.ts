import { getOrMake, lookup } from "../../../../core/maps.ts";
import { mapAllOrNull } from "../../../../core/lists.ts";
import { chunk, sumBy } from "../../../../../vendor/es-toolkit.ts";
import { CHARS_CAP, VALUES_CAP, type Bound, type CMakeVars } from "../file-build.ts";
import { genexValues } from "./genex.ts";
import type { Command } from "./syntax.ts";

/** Commands that set the variables they are given in ways the board doesn't follow; of them, those that find a system's library. */
const SETTERS = /^(?:get_\w+|find_\w+|foreach|math|cmake_parse_arguments|file|execute_process|pkg_check_modules|pkg_search_module|try_compile|try_run|check_\w+|separate_arguments|configure_file|cmake_path|set_from_env)$/;
const FINDERS = /^(?:find_library|find_package|find_path|find_file|find_program|pkg_check_modules|pkg_search_module)$/;
/**
 * How many variables deep a value is followed: one past it can't be read. An assumption: read with no cap, ESP-IDF
 * v6.0.3's CMake files nest four at most.
 */
const VARIABLE_DEPTH = 8;

export const listItems = (s: string): string[] => s.split(";");

/** What a `foreach()` walks: its items as written, or after `IN LISTS` (and no `ITEMS` yet) each list's values. */
const walkedBy = (rest: readonly string[]): string[] => {
    const at = rest.indexOf("IN");
    if (at < 0) return [...rest];
    const after = rest.slice(at + 1);
    const before = (word: string, i: number) => {
        const k = after.indexOf(word);
        return k >= 0 && k < i;
    };
    return after.flatMap((a, i) => {
        if (/^(?:LISTS|ITEMS|ZIP_LISTS)$/.test(a)) return [];
        return [before("LISTS", i) && !before("ITEMS", i) ? `\${${a}}` : a];
    });
};

/** `vars`: every value each variable is set to, here and above; `narrowed`: the globs a list filter or removal narrows afterwards. */
type Settings = Pick<CMakeVars, "vars" | "unknown" | "found"> & { globs: Map<string, string[]>; narrowed: Set<string> };

// The key is set even where the values are none: `set(FOO)` sets FOO empty.
const assign = (s: Settings, v: string, values: readonly string[]) => getOrMake(s.vars, v, () => []).push(...values);
const lose = (s: Settings, v: string) => {
    if (/^[A-Za-z_][\w-]*$/.test(v)) s.unknown.add(v);
};

type ListOp = (s: Settings, rest: readonly string[]) => void;
const append: ListOp = (s, rest) => assign(s, rest[0], rest.slice(1));
const loseList: ListOp = (s, rest) => lose(s, rest[0]);
const loseResult: ListOp = (s, rest) => lose(s, rest[rest.length - 1]);
const LIST = lookup<ListOp>({
    APPEND: append,
    PREPEND: append,
    INSERT: (s, rest) => assign(s, rest[0], rest.slice(2)),
    TRANSFORM: loseList,
    FILTER: loseList,
    ...Object.fromEntries(["GET", "JOIN", "SUBLIST", "FIND", "LENGTH", "POP_BACK", "POP_FRONT"].map((op) => [op, loseResult])),
});

type Setter = (s: Settings, first: string, rest: readonly string[], name: string) => void;

const otherCommand: Setter = (s, first, rest, name) => {
    if (!SETTERS.test(name)) return;
    [first, ...rest].forEach((a) => lose(s, a));
    if (FINDERS.test(name)) s.found.add(first);
};

const SET_BY = lookup<Setter>({
    set: (s, first, rest) => assign(s, first, rest.slice(0, rest.includes("CACHE") ? rest.indexOf("CACHE") : undefined).filter((a) => a !== "PARENT_SCOPE")),
    project: (s, first) => assign(s, "PROJECT_NAME", [first]),
    list: (s, first, rest) => {
        if (!rest[0]) return;
        LIST(first)?.(s, rest);
        if (/^(?:FILTER|REMOVE_ITEM|REMOVE_AT|REMOVE_DUPLICATES|POP_BACK|POP_FRONT|TRANSFORM)$/.test(first)) s.narrowed.add(rest[0]);
    },
    string: (s, first, rest) => {
        if ((first === "APPEND" || first === "PREPEND") && rest[0]) assign(s, rest[0], [rest.slice(1).join("")]);
        else rest.forEach((a) => lose(s, a));
    },
    foreach: (s, first, rest) => assign(s, first, walkedBy(rest)),
    file: (s, first, rest, name) => {
        otherCommand(s, first, rest, name);
        if (!/^GLOB(?:_RECURSE)?$/.test(first) || !rest[0]) return;
        const patterns = rest.slice(1).filter((a) => !/^(?:LIST_DIRECTORIES|RELATIVE|CONFIGURE_DEPENDS|FOLLOW_SYMLINKS|true|false)$/i.test(a));
        getOrMake(s.globs, rest[0], () => []).push(...(first === "GLOB_RECURSE" ? patterns.map((p) => p.replace(/([^/]*)$/, "**/$1")) : patterns));
    },
});

/** What a file's commands set, after what those above (`outer`) set: their lists are copied once, as this file appends to its own. */
export const variablesOf = (commands: readonly Command[], outer: CMakeVars): Settings =>
    commands.reduce(
        (settings, { name, args: [first, ...rest] }) => {
            if (first) (SET_BY(name) ?? otherCommand)(settings, first, rest, name);
            return settings;
        },
        { vars: new Map([...outer.vars].map(([k, v]) => [k, [...v]])), unknown: new Set(outer.unknown), found: new Set(outer.found), globs: new Map<string, string[]>(), narrowed: new Set<string>() }
    );

export type Expander = ReturnType<typeof createExpander>;

/** Expands arguments with the variables set (`fixed`: those that place folders, as paths from the file's folder); an expansion past a cap meets `bound`. */
export const createExpander = (fixed: ReadonlyMap<string, string>, { vars, unknown, found }: Pick<CMakeVars, "vars" | "unknown" | "found">, bound: Bound) => {
    const over = (): null => {
        bound.hit = true;
        return null;
    };
    /** A variable's values: null where it isn't set in a way followed, or lies past VARIABLE_DEPTH; one met inside its own values adds nothing. */
    const valuesOf = (v: string, path: readonly string[]): string[] | null => {
        const at = fixed.get(v);
        if (at !== undefined) return [at];
        if (path.includes(v)) return [""];
        const set = unknown.has(v) ? undefined : vars.get(v);
        // CMake's own variables come from the command line or the toolchain: out of reach, as the command line is.
        if (!set) return /^CMAKE_/.test(v) ? [""] : null;
        if (path.length >= VARIABLE_DEPTH) return null;
        // Not mapAllOrNull: VALUES_CAP is checked between items, and past it the bound is met.
        const values = set.flatMap(listItems).reduce<string[] | null>((out, raw) => {
            if (out === null) return null;
            const e = expandIn(raw, [...path, v]);
            if (!e) return null;
            out.push(...e.flatMap(listItems));
            return out.length > VALUES_CAP ? over() : out;
        }, []);
        return values && (values.length > 0 ? values : [""]);
    };
    /** An argument with its variables expanded: every value each may hold, null past VALUES_CAP values or CHARS_CAP characters. */
    const expandIn = (s: string, path: readonly string[]): string[] | null => {
        if (bound.hit) return null;
        const [head, ...rest] = s.split(/\$\{([A-Za-z_][\w-]*)\}/);
        // `rest` alternates a variable's name and the text after it.
        return chunk(rest, 2).reduce<string[] | null>(
            (acc, [name, after]) => {
                if (!acc) return null;
                const values = valuesOf(name, path);
                if (!values) return null;
                if (acc.length * values.length > VALUES_CAP) return over();
                const next = acc.flatMap((a) => values.map((x) => a + x + after));
                return sumBy(next, (y) => y.length) > CHARS_CAP ? over() : next;
            },
            [head]
        );
    };
    const expand = (s: string): string[] | null => expandIn(s, []);
    const oneValue = (s: string): string | null => {
        const e = expand(s);
        return e && e.length === 1 ? e[0] : null;
    };
    /** A name with only the variables that place it expanded (`${CMAKE_CURRENT_SOURCE_DIR}/io.c`); any other stays a choice. */
    const located = (s: string): string => s.replace(/\$\{([A-Za-z_]\w*)\}/g, (all, v: string) => fixed.get(v) ?? all);
    /** Each value a definitions argument may hold, its generator expressions and variables read (a condition's variables don't matter). */
    const argumentValues = (raw: string): string[] | null => {
        const top = genexValues(raw, bound);
        const values =
            top &&
            mapAllOrNull(top, (v) => {
                const expanded = expand(v);
                return expanded && mapAllOrNull(expanded.flatMap(listItems), (part) => genexValues(part, bound));
            });
        return values && values.flat(2).flatMap(listItems).filter((y) => y.trim());
    };
    /** A link item's values, a value the board can't place kept as written (a library file's path, a package's variable). */
    const linkValues = (item: string): string[] => {
        const out = new Set<string>();
        // Each variable once: one that names itself (`set(LIBS ${LIBS} m)`) adds nothing.
        const walked = new Set<string>();
        const todo = [item];
        // A variable's values in its place keep the build's order, which decides those kept under VALUES_CAP; a stack, as a chain may run deeper than the call stack.
        // hot path: a depth-first walk, which reachable's breadth first can't be: as a queue, 83 of ESP-IDF's 3,478 folders differ
        for (let x = todo.pop(); x !== undefined && out.size <= VALUES_CAP; x = todo.pop()) {
            const whole = /^\$\{([A-Za-z_][\w-]*)\}$/.exec(x)?.[1];
            // A library a `find_…` found is the system's.
            if (whole !== undefined && found.has(whole)) continue;
            const set = whole === undefined || unknown.has(whole) ? undefined : vars.get(whole);
            if (whole === undefined || !set) {
                (expand(x)?.flatMap(listItems) ?? [x]).forEach((y) => out.add(y));
                continue;
            }
            if (walked.has(whole)) continue;
            walked.add(whole);
            todo.push(...set.flatMap(listItems).reverse());
        }
        if (out.size > VALUES_CAP) bound.hit = true;
        return [...out];
    };
    return { expand, oneValue, located, argumentValues, linkValues };
};
