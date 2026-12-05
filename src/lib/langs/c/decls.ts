/**
 * File-scope declarations of a C file, or of a header read by C++'s grammar, in C's one namespace of ordinary names
 * (struct, union and enum tags live in their own and are left out). File scope is the top level and what conditionals
 * and `extern "C" {}` hold there. A name is in doubt where the file may declare it in a way the tree doesn't show: an
 * ERROR node, a file-scope expression (a macro's use), a declarator holding an error or shaped as a macro's use
 * (`int FN(helper)(void)`), or a splice with the line before or after.
 */

import { lookup, pushTo } from "../../core/maps.ts";
import { afterSubtree, child, children, subtree, textOf, type Flat } from "../../engine/syntax.ts";
import { closingParen } from "../../core/text.ts";
import { takeRightWhile } from "../../../vendor/es-toolkit.ts";
import { ATTRIBUTES, shapesIn, tokenize, tokens } from "./expand.ts";
import { SPLICE } from "./preproc.ts";

type DeclKind = "function" | "variable" | "typedef" | "enumerator";

export type Decl = {
    name: string;
    kind: DeclKind;
    /** A function definition's node; -1 for a declaration. */
    def: number;
    node: number;
    /** Where its name starts. */
    at: number;
    isStatic: boolean;
    isInline: boolean;
    /** Written `(name)(…)`, which only a same-named macro needs. */
    parenthesized: boolean;
    /** An attribute before its body that makes it weak, an alias, an ifunc, or names its symbol (an asm label). */
    weak: boolean;
    /** Identifiers among its specifiers that aren't its type: macros, likely. */
    specMacros: string[];
    /** The identifier read as its type, which a macro may write with `static` (`#define LOCAL_INT static int`). */
    typeName: string | null;
    /** Identifiers after a function's declarator, before its `;`, `,` or body: a macro there may make it weak or name its symbol. */
    trailing: string[];
};

export type Decls = {
    byName: Map<string, Decl[]>;
    doubtful: Set<string>;
    /** Those of them written as a definition may be: a name and its parenthesized list before a `{` or a name (`int f(void) BEGIN`). */
    defShaped: Set<string>;
    /** Function definitions whose body holds an error: if its unit isn't trusted, the parser may have swallowed declarations after it. */
    brokenBodies: number[];
    definitions: number[];
};

export const INLINE = /^(?:inline|__inline|__inline__|__forceinline)$/;
/** Attributes that let the linker pick another definition or symbol; `asm(…)` is an asm label. */
export const WEAK = /\b(?:weak|weakref|alias|selectany|ifunc)\b|\b(?:__asm__|__asm|asm)\s*\(/;
/** Words after a function's declarator that name no macro. */
export const AFTER_DECLARATOR = new Set(["const", "volatile", "restrict", "__restrict", "__restrict__", "noexcept", "throw", "override", "final"]);

/** Nodes that hold file-scope declarations. */
const CONTAINERS = new Set(["translation_unit", "preproc_if", "preproc_ifdef", "preproc_elif", "preproc_elifdef", "preproc_else", "linkage_specification", "declaration_list"]);
const DECLARATORS = new Set(["pointer_declarator", "pointer_type_declarator", "array_declarator", "parenthesized_declarator", "attributed_declarator", "init_declarator", "function_declarator", "reference_declarator"]);
const KEYWORD_TYPES = new Set(["primitive_type", "struct_specifier", "union_specifier", "enum_specifier"]);

const wordsIn = (t: Flat, n: number): string[] => [...textOf(t, n).matchAll(/[A-Za-z_]\w*/g)].map((m) => m[0]);

export const definitionShapes = (text: string, from: number, to: number): string[] => shapesIn(tokens(text, from, to));

/** A node the parser couldn't read: an ERROR, or a MISSING one, a `::` missing from a qualified name aside (`nameOf`). */
const unread = (t: Flat, i: number): boolean =>
    t.type[i] === "ERROR" || (t.end[i] === t.start[i] && t.first[i] < 0 && !(t.type[i] === "::" && t.type[t.parent[i]] === "qualified_identifier"));
const errorOutside = (t: Flat, n: number, skip: ReadonlySet<string>): boolean => {
    // hot path: one pass that jumps past each skipped subtree; as subtree(t, n).some(…) the corpus ran 10–32% slower.
    for (let i = n, end = afterSubtree(t, n); i < end; i++) {
        if (skip.has(t.type[i])) {
            i = afterSubtree(t, i) - 1;
            continue;
        }
        if (unread(t, i)) return true;
    }
    return false;
};
const NOTHING: ReadonlySet<string> = new Set();
const PARAMETER_LISTS: ReadonlySet<string> = new Set(["parameter_list"]);
const hasError = (t: Flat, n: number): boolean => errorOutside(t, n, NOTHING);
/** A declarator's error, what its parameter lists hold aside. */
const declaratorError = (t: Flat, n: number): boolean => errorOutside(t, n, PARAMETER_LISTS);

type DeclaratorName = { name: number; isFunction: boolean; parenthesized: boolean; scoped: boolean };

/** Declarators that wrap the one around a name without changing what it declares. */
const WRAPPERS = new Set(["parenthesized_declarator", "attributed_declarator", "init_declarator"]);
const NAMES = new Set(["identifier", "type_identifier"]);

const innerOf = (t: Flat, x: number): number => {
    const inner = child(t, x, "declarator");
    if (inner >= 0) return inner;
    return children(t, x).findLast((c) => t.named[c] && (DECLARATORS.has(t.type[c]) || NAMES.has(t.type[c]) || t.type[c] === "qualified_identifier")) ?? -1;
};

/**
 * A declarator's name node, and whether the declarator right around it is a function's (`f(…)`, `*f(…)`), not a
 * pointer's or an array's (`(*f)(…)`). C++'s grammar reads a C header's `API size_t f(…)` as `size_t::f`, a qualified
 * name with no `::` written: `scoped` says the type was read so.
 */
const nameOf = (t: Flat, d: number): DeclaratorName | null => {
    const walk = (x: number, scoped: boolean, chain: readonly number[]): DeclaratorName | null => {
        if (x >= 0 && t.type[x] === "qualified_identifier" && !scoped) return unwrittenScope(x, chain);
        if (x >= 0 && DECLARATORS.has(t.type[x])) return inside(x, scoped, chain);
        if (x < 0 || !NAMES.has(t.type[x])) return null;
        const wrappers = takeRightWhile(chain, (c) => WRAPPERS.has(t.type[c]));
        const around = chain.at(-1 - wrappers.length);
        const isFunction = around !== undefined && t.type[around] === "function_declarator";
        return { name: x, isFunction, parenthesized: isFunction && wrappers.some((c) => t.type[c] === "parenthesized_declarator"), scoped };
    };
    const unwrittenScope = (x: number, chain: readonly number[]): DeclaratorName | null => {
        const scope = child(t, x, "scope");
        const name = child(t, x, "name");
        if (scope < 0 || name < 0 || t.text.slice(t.end[scope], t.start[name]).includes("::")) return null;
        return walk(name, true, chain);
    };
    const inside = (x: number, scoped: boolean, chain: readonly number[]): DeclaratorName | null => {
        const last = chain.at(-1);
        // A function returning a function is no C: a macro's use read as a declarator, `FN(helper)(void)`.
        if (t.type[x] === "function_declarator" && last !== undefined && t.type[last] === "function_declarator") return null;
        return walk(innerOf(t, x), scoped, [...chain, x]);
    };
    return walk(d, false, []);
};

/** Specifiers that write the type: after one, no identifier is the type. */
const TYPE_WRITERS = new Set([...KEYWORD_TYPES, "macro_type_specifier", "sized_type_specifier"]);

const IDENTS = lookup<(t: Flat, c: number) => string[]>({
    type_identifier: (t, c) => [textOf(t, c)],
    identifier: (t, c) => [textOf(t, c)],
    // `STACK_OF(X509) *f(…)`: a macro writes the type; nothing names it.
    macro_type_specifier: (t, c) => {
        const name = child(t, c, "name");
        return name >= 0 ? [textOf(t, name)] : [];
    },
    ERROR: wordsIn,
    sized_type_specifier: (t, c) => children(t, c).filter((g) => t.type[g] === "type_identifier").map((g) => textOf(t, g)),
});
const NO_IDENTS = (): string[] => [];

const specifiersOf = (t: Flat, n: number, scoped = false) => {
    const parts = children(t, n).filter((c) => t.field[c] !== "declarator" && t.field[c] !== "body");
    const inline = (c: number) => t.type[c] === "function_specifier" || INLINE.test(textOf(t, c));
    const isStatic = parts.some((c) => t.type[c] === "storage_class_specifier" && textOf(t, c) === "static");
    const others = parts.filter((c) => t.type[c] !== "storage_class_specifier" && !inline(c));
    const idents = others.flatMap((c) => (IDENTS(t.type[c]) ?? NO_IDENTS)(t, c));
    // Anywhere before the body: `__attribute__((weak))`, `[[gnu::alias("f")]]`, `int f(void) __asm__("g");`.
    const body = child(t, n, "body");
    const weak = WEAK.test(t.text.slice(t.start[n], body >= 0 ? t.start[body] : t.end[n]));
    // The last identifier is the type, unless a keyword wrote it or the grammar read it as a scope.
    const typed = !others.some((c) => TYPE_WRITERS.has(t.type[c])) && !scoped && idents.length > 0;
    return { isStatic, isInline: parts.some(inline), weak, specMacros: typed ? idents.slice(0, -1) : idents, typeName: typed ? idents[idents.length - 1] : null };
};

/** How many characters past a function's declarator are read for the words before its `;`. The tests' farthest `;` is 18 characters on; 2000 is an assumption that bounds the read where none follows. */
const TRAILING_SPAN = 2000;

/** Past a `[[…]]` attribute that starts at `from`: the index of its closing `]]`'s second bracket, or past the end. */
const pastAttribute = (toks: readonly { tok: string }[], from: number): number => {
    const close = toks.findIndex((x, k) => k >= from && x.tok === "]" && toks[k + 1]?.tok === "]");
    return (close < 0 ? toks.length : close) + 1;
};

/** `skip` holds K&R parameter declarations. A macro's use gives its name only: `SYM(helper_v2)` gives `SYM`. */
const trailingOf = (text: string, from: number, to: number, skip: [number, number][]): string[] => {
    const out: string[] = [];
    const toks = tokenize(text, from, to).filter((x) => !skip.some(([a, b]) => x.at >= a && x.at < b));
    const words = toks.map((x) => x.tok);
    // hot path: a one-pass cursor over the words after a declarator, which skips attributes and a macro's arguments whole.
    for (let i = 0; i < toks.length; i++) {
        const tok = toks[i].tok;
        if (tok === ";" || tok === "," || tok === "{" || tok === "=") break;
        if (tok === "[" && toks[i + 1]?.tok === "[") {
            i = pastAttribute(toks, i);
            continue;
        }
        if (!/^[A-Za-z_]/.test(tok)) continue;
        if (!ATTRIBUTES.has(tok) && !AFTER_DECLARATOR.has(tok)) out.push(tok);
        if (toks[i + 1]?.tok !== "(") continue;
        const end = closingParen(words, i + 1);
        i = end < 0 ? toks.length : end;
    }
    return out;
};

const SPLICED_BEFORE = new RegExp(`${SPLICE}$`);
const SPLICED_AFTER = new RegExp(`^${SPLICE}`);
/** Whether a name is spliced to the line before or after it: the preprocessor reads another identifier there. */
export const spliced = (text: string, start: number, end: number): boolean => SPLICED_BEFORE.test(text.slice(Math.max(0, start - 64), start)) || SPLICED_AFTER.test(text.slice(end, end + 64));

const kindOf = (isTypedef: boolean, isFunction: boolean): DeclKind => {
    if (isTypedef) return "typedef";
    return isFunction ? "function" : "variable";
};

type Walk = { t: Flat; found: Decls };

/** A region the tree can't read: every name in doubt, those shaped as a definition as perhaps defined. */
const doubt = ({ t, found }: Walk, n: number): void => {
    wordsIn(t, n).forEach((x) => found.doubtful.add(x));
    definitionShapes(t.text, t.start[n], t.end[n]).forEach((x) => found.defShaped.add(x));
};
/** A macro's use read as a definition: every name in doubt, and perhaps defined. */
const doubtAll = ({ t, found }: Walk, n: number): void => {
    wordsIn(t, n).forEach((x) => found.doubtful.add(x));
    wordsIn(t, n).forEach((x) => found.defShaped.add(x));
};
/** A declaration, or where its name is spliced to the line around it, one the tree can't read. */
const add = ({ t, found }: Walk, d: Decl, nameNode: number): void => {
    if (spliced(t.text, t.start[nameNode], t.end[nameNode])) {
        found.doubtful.add(d.name);
        found.defShaped.add(d.name);
        return;
    }
    pushTo(found.byName, d.name, d);
};

const enumerators = (w: Walk, n: number): void => {
    const { t } = w;
    subtree(t, n)
        .filter((k) => t.type[k] === "enumerator")
        .forEach((i) => {
            const name = child(t, i, "name");
            if (name >= 0) add(w, { name: textOf(t, name), kind: "enumerator", def: -1, node: i, at: t.start[name], isStatic: false, isInline: false, parenthesized: false, weak: false, specMacros: [], typeName: null, trailing: [] }, name);
        });
};

const definition = (w: Walk, c: number): void => {
    const { t, found } = w;
    const d = child(t, c, "declarator");
    const body = child(t, c, "body");
    if (body >= 0 && hasError(t, body)) found.brokenBodies.push(c);
    const named = d >= 0 && !declaratorError(t, d) ? nameOf(t, d) : null;
    // A definition with no type is a macro's use read as one (`TEST(name) {`), not C since C99.
    if (!named || child(t, c, "type") < 0) return d >= 0 ? doubtAll(w, d) : undefined;
    found.definitions.push(c);
    // K&R parameter declarations sit between the declarator and the body.
    const skip = children(t, c)
        .filter((k) => t.type[k] === "declaration" && t.start[k] >= t.end[d])
        .map((k): [number, number] => [t.start[k], t.end[k]]);
    const trailing = trailingOf(t.text, t.end[d], body >= 0 ? t.start[body] : t.end[c], skip);
    add(w, { name: textOf(t, named.name), kind: "function", def: c, node: c, at: t.start[named.name], ...specifiersOf(t, c, named.scoped), parenthesized: named.parenthesized, trailing }, named.name);
};

const declarator = (w: Walk, c: number, d: number, isTypedef: boolean): void => {
    const { t } = w;
    if (t.type[d] === "ERROR") return doubt(w, d);
    if (t.field[d] !== "declarator") return;
    const named = !declaratorError(t, d) ? nameOf(t, d) : null;
    if (!named) return doubt(w, d);
    const kind = kindOf(isTypedef, named.isFunction);
    // A declaration missing its `;` (the grammar's MISSING one) ends where the text's `;` does.
    const trailing = kind === "function" ? trailingOf(t.text, t.end[d], Math.min(t.text.length, t.end[d] + TRAILING_SPAN), []) : [];
    add(w, { name: textOf(t, named.name), kind, def: -1, node: c, at: t.start[named.name], ...specifiersOf(t, c, named.scoped), parenthesized: named.parenthesized, trailing }, named.name);
};

const declaration = (w: Walk, c: number, isTypedef: boolean): void => {
    enumerators(w, c);
    children(w.t, c).forEach((d) => declarator(w, c, d, isTypedef));
};

const AT_FILE_SCOPE = lookup<(w: Walk, c: number) => void>({
    ERROR: doubt,
    expression_statement: doubt,
    // `enum { A, B };` with no declarator: its enumerators are the file's names.
    enum_specifier: enumerators,
    struct_specifier: enumerators,
    union_specifier: enumerators,
    function_definition: definition,
    declaration: (w, c) => declaration(w, c, false),
    type_definition: (w, c) => declaration(w, c, true),
});

const visit = (w: Walk, n: number): void => children(w.t, n).forEach((c) => (AT_FILE_SCOPE(w.t.type[c]) ?? inContainer)(w, c));
const inContainer = (w: Walk, c: number): void => {
    if (CONTAINERS.has(w.t.type[c])) visit(w, c);
};

export const declsOf = (t: Flat): Decls => {
    const found: Decls = { byName: new Map(), doubtful: new Set(), defShaped: new Set(), brokenBodies: [], definitions: [] };
    visit({ t, found }, 0);
    return found;
};
