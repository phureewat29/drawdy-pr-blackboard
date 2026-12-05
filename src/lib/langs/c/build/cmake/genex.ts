import { isNotNil } from "../../../../../vendor/es-toolkit.ts";
import { VALUES_CAP, type Bound } from "../file-build.ts";

/** Generator expressions whose value is their argument where their condition holds. */
const CONDITIONS = /^(?:0|1|BOOL|CONFIG|PLATFORM_ID|C_COMPILER_ID|CXX_COMPILER_ID|C_COMPILER_VERSION|CXX_COMPILER_VERSION|COMPILE_LANGUAGE|COMPILE_LANG_AND_ID|LINK_LANGUAGE|AND|OR|NOT|STREQUAL|EQUAL|VERSION_\w+|TARGET_EXISTS|IN_LIST|BUILD_INTERFACE|BUILD_LOCAL_INTERFACE|LINK_ONLY|TARGET_NAME_IF_EXISTS)$/;

/** Where the generator expression whose `$<` is at `at` closes: its `>`, or the text's end. */
export const genexEnd = (s: string, at: number): number => {
    let depth = 0;
    // hot path: a one-pass character scanner, the nesting depth its state
    for (let end = at; end < s.length; end++) {
        if (s[end] === "<" && s[end - 1] === "$") depth++;
        if (s[end] === ">" && --depth === 0) return end;
    }
    return s.length;
};

/** Where a generator expression's text splits: at each separator outside nested `$<…>`. */
const topSeparators = (s: string, sep: string): number[] => {
    const cuts: number[] = [];
    let depth = 0;
    // hot path: a one-pass character scanner, the nesting depth its state
    for (let k = 0; k < s.length; k++) {
        if (s[k] === "<" && s[k - 1] === "$") depth++;
        if (s[k] === ">" && depth > 0) depth--;
        if (s[k] === sep && depth === 0) cuts.push(k);
    }
    return cuts;
};

const splitTop = (s: string, sep: string): string[] => {
    const cuts = topSeparators(s, sep);
    const ends = [...cuts, s.length];
    return [-1, ...cuts].map((cut, i) => s.slice(cut + 1, ends[i]));
};

const headOf = (s: string): [head: string, arg: string] => {
    const [head, ...rest] = splitTop(s, ":");
    return [head, rest.join(":")];
};

/** The generator expressions read: `$<IF:…>`, `$<INSTALL_INTERFACE:…>` (none of the build's), and those whose value is their argument where their condition holds. */
const readable = (head: string) => head === "IF" || head === "INSTALL_INTERFACE" || head.startsWith("$<") || CONDITIONS.test(head);

const genexArgument = (head: string, arg: string, bound: Bound): string[] | null => {
    if (head === "INSTALL_INTERFACE") return [];
    if (head !== "IF") return genexValues(arg, bound);
    // Each branch is read, a null before it or not: one may meet `bound`, which holds for the whole file's reading.
    const parts = splitTop(arg, ",").slice(1).map((p) => genexValues(p, bound));
    return parts.every(isNotNil) ? parts.flat() : null;
};

/** The values a text with generator expressions may take; null where one can't be read (`$<TARGET_PROPERTY:…>`) or they pass VALUES_CAP (`bound` met). */
export const genexValues = (s: string, bound: Bound = { hit: false }): string[] | null => {
    const at = s.indexOf("$<");
    if (at < 0) return [s];
    if (bound.hit) return null;
    const end = genexEnd(s, at);
    const [head, arg] = headOf(s.slice(at + 2, end));
    if (!readable(head)) return null;
    const values = genexArgument(head, arg, bound);
    const rest = genexValues(s.slice(end + 1), bound);
    if (!values || !rest) return null;
    if (values.length * rest.length > VALUES_CAP) {
        bound.hit = true;
        return null;
    }
    return values.flatMap((v) => rest.map((r) => s.slice(0, at) + v + r));
};
