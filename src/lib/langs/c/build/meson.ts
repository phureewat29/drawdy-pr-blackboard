import { flagsIn, joinOptions } from "./flags.ts";
import { depthsAfter, finish, givenTo, joinParts, readingOf, type FileBuild, type Part } from "./file-build.ts";
import type { Target } from "./sources.ts";

/** Calls whose value is imported: `dependency()`, libraries found, subprojects. */
const IMPORTS = /^(declare_dependency|dependency|subproject|find_library|\w+\.find_library|\w+\.get_variable|\w+\.dependency|\w+\.find_program)\s*\(/;
const KEYWORDS = /^(?:true|false|and|or|not|if|else|elif|endif|foreach|endforeach|in)$/;

/** The strings of a text, each a list's item, an option written apart from its value joined to it (`'-include', 'mock.h'`). */
const items = (s: string) => joinOptions([...s.matchAll(/'((?:\\.|[^'\\])*)'/g)].map((m) => m[1]));

/** The variables a value names, as Meson's names (`@meson:`), its calls and keywords aside. */
const names = (s: string) =>
    [...s.replace(/'(?:\\.|[^'\\])*'/g, " ").matchAll(/\b([A-Za-z_]\w*)\b(?!\s*\()(?!\s*:)/g)]
        .map((m) => m[1])
        .filter((n) => !KEYWORDS.test(n))
        .map((n) => `@meson:${n}`);

export const readMeson = (path: string, text: string): FileBuild => {
    const { dir, body, bound, place, keep } = readingOf(path, text);
    const folders = [...body.matchAll(/\binclude_directories\s*\(([^)]*)\)/g)].flatMap((m) => [
        ...[...m[1].matchAll(/'([^']*)'/g)].map((a) => keep(a[1])),
        // A folder held in a variable or built by a function: not placed.
        { open: /[A-Za-z_]/.test(m[1].replace(/'[^']*'|\b\w+\s*:\s*\w+/g, "")) },
    ]);
    // An option whose value isn't the next string (`'-D', name`, `'-include' + x`): not placed.
    const flags = [flagsIn(body, path), ...items(body).map((item) => flagsIn(item, path)), { openDefines: /'(?:-[DU]|-include|-imacros)'\s*(?:\+|,(?!\s*')|\])/.test(body) }];
    const lines = body.split("\n");
    const depths = depthsAfter(lines, /^\s*(?:if|foreach)\b/, /^\s*end(?:if|foreach)\b/);
    const listed = lines.map((line, i): Part => {
        const sub = /^\s*subdir\s*\(\s*(?:'([^']*)'|(.*?))\s*\)/.exec(line);
        return { sources: [...line.matchAll(/'([^']*\.c)'/g)].map((s) => ({ name: s[1], from: dir, conditional: depths[i] > 0 })), subdirs: sub ? [sub[1] !== undefined ? place(sub[1]) : null] : [] };
    });
    /** A call's arguments, from its `(` at `open` to the `)` that closes it; a list's, from its `[`. */
    const callAt = (open: number) => {
        let depth = 0;
        // hot path: a one-pass bracket scanner, the nesting depth its state
        for (let k = open; k < body.length; k++) {
            if (body[k] === "(" || body[k] === "[") depth++;
            if ((body[k] === ")" || body[k] === "]") && --depth === 0) return body.slice(open + 1, k);
        }
        return body.slice(open + 1);
    };
    /** A keyword argument's value, in the arguments of the call whose `(` is at `open`: its list's names and strings. */
    const kwarg = (open: number, key: string): string | null => {
        const args = callAt(open);
        const m = new RegExp(`\\b${key}\\s*:\\s*`).exec(args);
        if (!m) return null;
        const at = m.index + m[0].length;
        return args[at] === "[" ? callAt(open + 1 + at) : (/^[^,)]*/.exec(args.slice(at))?.[0] ?? "");
    };
    const listOf = (v: string): string | null => {
        const m = new RegExp(`^\\s*${v}\\s*\\+?=\\s*\\[`, "m").exec(body);
        return m ? callAt(m.index + m[0].length - 1) : null;
    };
    const dependencyAt = (open: number): Part[] => {
        const given = kwarg(open, "compile_args");
        const list = given !== null && /^\s*[A-Za-z_]\w*\s*$/.test(given) ? listOf(given.trim()) : given;
        return [
            { openDefines: given !== null && list === null },
            ...items(list ?? "").map((item) => flagsIn(item, path)),
            ...[...(kwarg(open, "include_directories") ?? "").matchAll(/'([^']*)'/g)].map((d) => keep(d[1])),
            { links: names(kwarg(open, "dependencies") ?? "") },
        ];
    };
    // A dependency a file declares gives its compile arguments and folders; one imported gives none the board reads; a list or another variable passes on what it names.
    const declared = [...body.matchAll(/^\s*([A-Za-z_]\w*)\s*(\+?=)\s*(.*)$/gm)].map((m): Part => {
        const v = `@meson:${m[1]}`;
        const call = IMPORTS.exec(m[3]);
        if (call && call[1] !== "declare_dependency") return { imported: [v] };
        const valueAt = m.index + m[0].length - m[3].length;
        return { ...givenTo(v, call ? dependencyAt(valueAt + call[0].length - 1) : [{ links: names(m[3].startsWith("[") ? callAt(valueAt) : m[3]) }]), made: [v] };
    });
    const linked = [...body.matchAll(/\bdependencies\s*:/g)].map((m): Part => {
        const at = m.index + m[0].length;
        const rest = body.slice(at).trimStart();
        return { links: names(rest.startsWith("[") ? callAt(at + body.slice(at).indexOf("[")) : (/^[^,)]*/.exec(rest)?.[0] ?? "")) };
    });
    // The programs and libraries, one per call (two of a name, one in each branch of an `if`, stay two): their sources, positional and `sources:`.
    const targets = [...body.matchAll(/\b(?:executable|library|shared_library|static_library|both_libraries|shared_module)\s*\(/g)].map((m): Target => {
        const args = callAt(m.index + m[0].length - 1);
        return { name: /'([^']*)'/.exec(args)?.[1] ?? "", file: path, sources: [...args.matchAll(/'([^']*\.c)'/g)].map((s) => ({ name: s[1], from: dir, conditional: false })), uses: [], branch: [] };
    });
    return finish({ ...joinParts([...folders, ...flags, ...listed, ...declared, ...linked]), targets }, bound, []);
};
