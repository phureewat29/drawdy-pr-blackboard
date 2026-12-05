import { child, childOfType, children, closest, isComment, namedChildren, nextSibling, subtree, type Flat } from "../../engine/syntax.ts";
import { stripComments } from "../../core/text.ts";
import { nameOf } from "./nodes.ts";

/** Kotlin's hard keywords, never an identifier unless backquoted; tree-sitter reads `null`, `true`, `false`, `break`, `continue` and `X::class`'s `class` as identifiers, so those are no sign. */
const HARD: ReadonlySet<string> = new Set(["as", "class", "do", "else", "for", "fun", "if", "in", "interface", "is", "object", "package", "return", "super", "this", "throw", "try", "typealias", "typeof", "val", "var", "when", "while"]);

const DECLARATION_LEVEL: ReadonlySet<string> = new Set(["source_file", "class_body", "enum_class_body"]);
const DECLARATIONS: ReadonlySet<string> = new Set(["package_header", "import", "import_list", "file_annotation", "shebang_line", "line_comment", "block_comment", "class_declaration", "object_declaration", "function_declaration", "property_declaration", "type_alias", "companion_object", "anonymous_initializer", "secondary_constructor", "enum_entry", "getter", "setter"]);

/**
 * Whether a tree carries a sign of a reading the compiler wouldn't make. tree-sitter-kotlin 1.1.0 misreads some code
 * with no ERROR node (diffed against kotlinc's parse on okhttp, coil and ktor): a declaration read as an expression
 * leaves a hard keyword as an identifier (`annotation class X`, `expect object X {`, a `when` guard's `if`); `: I by d {`
 * reads the class body as the delegate's trailing lambda; `context(A)` on its own line puts an expression where only
 * declarations stand. Such a file draws nothing, and any word in it is unknown in its package.
 */
export const misread = (t: Flat): boolean => {
    if (t.errors > 0) return true;
    // hot path: every node of every Kotlin file; as `findNode`, misread over the corpus's 1,283 Kotlin files took 6 to 9% longer, either side first.
    for (let n = 0; n < t.count; n++) if (misreadAt(t, n)) return true;
    return false;
};

const misreadAt = (t: Flat, n: number): boolean => {
    const ty = t.type[n];
    return (
        (t.named[n] && t.parent[n] >= 0 && DECLARATION_LEVEL.has(t.type[t.parent[n]]) && !DECLARATIONS.has(ty) && !leadingAnnotations(t, n)) ||
        (ty === "identifier" && HARD.has(t.text.slice(t.start[n], t.end[n])) && !classLiteral(t, n)) ||
        (ty === "explicit_delegation" && namedChildren(t, n).some((c) => t.type[c] === "call_expression" && namedChildren(t, c).some((x) => t.type[x] === "annotated_lambda")))
    );
};

/** Whether a node is annotations alone, read apart from the declaration after them (`@OptIn(X::class)` as `@OptIn` and `(X::class)`): they are that declaration's. */
export const leadingAnnotations = (t: Flat, n: number): boolean => {
    if (t.type[n] !== "annotated_expression" || !annotationsOnly(t, n)) return false;
    const next = nextSibling(t, n, (x) => !t.named[x] || isComment(t, x) || (t.type[x] === "annotated_expression" && annotationsOnly(t, x)));
    return next >= 0 && DECLARATIONS.has(t.type[next]) && !/package_header|import/.test(t.type[next]);
};

const annotationsOnly = (t: Flat, n: number): boolean => namedChildren(t, n).every((c) => t.type[c] === "annotation" || t.type[c] === "parenthesized_expression" || (t.type[c] === "annotated_expression" && annotationsOnly(t, c)));

const classLiteral = (t: Flat, n: number): boolean => {
    if (t.text.slice(t.start[n], t.end[n]) !== "class") return false;
    const p = t.parent[n];
    if (p < 0 || (t.type[p] !== "navigation_expression" && t.type[p] !== "callable_reference")) return false;
    const siblings = children(t, p);
    return siblings.slice(0, siblings.indexOf(n)).some((c) => !t.named[c] && t.type[c] === "::");
};

/** Kotlin's comments gone: a `//` one to the line's end, and block ones, which nest (a `/*` inside one opens another), so not `stripComments`. Strings aren't read. */
const withoutComments = (text: string): string =>
    text.split(/(\/\/|\/\*|\*\/|\n)/).reduce(
        (s, part) => {
            if (s.line) return part === "\n" ? { ...s, out: s.out + part, line: false } : s;
            if (part === "/*") return { ...s, depth: s.depth + 1 };
            if (s.depth > 0) return part === "*/" ? { ...s, depth: s.depth - 1 } : s;
            return part === "//" ? { ...s, line: true } : { ...s, out: s.out + part };
        },
        { out: "", depth: 0, line: false }
    ).out;

export const packageOfText = (text: string): string => /^\s*package\s+([\w.`]+)/m.exec(withoutComments(text))?.[1]?.replace(/`/g, "") ?? "";

/** The names a file's text may declare, read with patterns; comments and strings count too, since more names only make more lookups unknown. With `callables`, functions and properties alone. */
export const declaredNames = (text: string, callables = false): Set<string> => {
    const funs = /\b(?:fun|val|var)\s+(?:<[^>{}()=]*>\s*)?(?:[\w.?<>, *]+\.)?(?:`([^`\n]+)`|([A-Za-z_]\w*))/g;
    const classes = /\b(?:class|interface|object|typealias)\s+(?:`([^`\n]+)`|([A-Za-z_]\w*))/g;
    return new Set((callables ? [funs] : [funs, classes]).flatMap((re) => [...text.matchAll(re)].map((m) => m[1] ?? m[2])));
};

const checksType = (t: Flat, n: number): boolean => subtree(t, n).some((y) => t.type[y] === "is_expression");

const holderName = (t: Flat, x: number): number => {
    const ty = t.type[x];
    if (ty === "function_declaration") return child(t, x, "name");
    if (ty !== "getter" && ty !== "setter") return -1;
    const prop = childOfType(t, t.parent[x], "variable_declaration");
    return prop >= 0 ? childOfType(t, prop, "identifier") : -1;
};

/**
 * The functions and properties a file's tree declares with a contract that may smart cast
 * (`returns(true) implies (x is T)`, `(x is T) holdsIn block`): after a call of one, or an access through its
 * accessor, what it's called with and on may be more than their declared types. Null when a contract stands in
 * neither (then any declaration of the file may be one).
 */
export const castersOfTree = (t: Flat): string[] | null => {
    const out: string[] = [];
    // hot path: every node of every Kotlin file; as `nodesWhere` and `mapAllOrNull`, castersOfTree over the corpus's 1,283 Kotlin files took 7 to 9% longer, either side first.
    for (let n = 0; n < t.count; n++) {
        if (t.type[n] !== "identifier" || !/^(implies|holdsIn)$/.test(nameOf(t, n))) continue;
        const lam = closest(t, t.parent[n], (x) => t.type[x] === "lambda_literal" || STOPS.has(t.type[x]));
        if (!checksType(t, lam >= 0 && t.type[lam] === "lambda_literal" ? lam : t.parent[n])) continue;
        const holder = closest(t, lam, (x) => STOPS.has(t.type[x]));
        const id = holder >= 0 ? holderName(t, holder) : -1;
        if (id < 0) return null;
        out.push(nameOf(t, id));
    }
    return out;
};

/** A function, an accessor, or code a contract can't be written in. */
const STOPS: ReadonlySet<string> = new Set(["function_declaration", "getter", "setter", "anonymous_function", "secondary_constructor", "anonymous_initializer", "class_body", "enum_class_body", "source_file"]);

/** For a file whose tree isn't trusted: any it may declare, if it writes `implies` or `holdsIn`. */
export const castersOfText = (text: string): string[] => (/\b(implies|holdsIn)\b/.test(text) ? [...declaredNames(text, true)] : []);

/** The classes a Java file may declare, and its package: Kotlin code of that package sees them before its star imports, and the Kotlin linker reads no Java. */
export const javaClasses = (text: string): { pkg: string; names: Set<string> } => ({
    pkg: /^\s*package\s+([\w.]+)\s*;/m.exec(stripComments(text))?.[1] ?? "",
    names: new Set([...text.matchAll(/\b(?:class|interface|enum|record)\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1])),
});
