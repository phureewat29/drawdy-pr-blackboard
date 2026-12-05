import { mapAllOrNull } from "../../../core/lists.ts";
import { memoize } from "../../../../vendor/es-toolkit.ts";
import { AFTER_DECLARATOR, INLINE, WEAK, type Decl } from "../decls.ts";
import { attributeSplit, mayWrite } from "../expand.ts";
import type { Macro } from "../preproc.ts";
import { reserved } from "../reserved.ts";
import type { Declared } from "./declared.ts";
import { C_SOURCE, SOURCE, type Reads } from "./reads.ts";
import type { Tus } from "./tu.ts";

/** Words a specifier macro may expand to that change nothing a call depends on. */
const NEUTRAL = new Set(["extern", "const", "volatile", "register", "auto", "signed", "unsigned", "short", "long", "int", "char", "float", "double", "void", "_Bool", "bool", "__extension__", "__restrict", "__restrict__", "restrict", "_Noreturn", "noreturn", "__cdecl", "__stdcall", "__fastcall", "__thiscall", "__vectorcall", "__export", "__import", "struct", "union", "enum", "_Complex", "_Atomic", "__const", "__const__", "__volatile", "__volatile__", "__signed", "__signed__"]);
/** Words reserved to the implementation that name a type: the compilers' own integer, vector and floating types. Any other a system header may define, as glibc's `__always_inline` or `__weak_symbol`. */
const RESERVED_TYPE = /^(?:__int(?:8|16|32|64|128)|__m\d+[a-z]*|_Float\d+x?|_Decimal\d+|__bf16|__fp16|__float(?:80|128)|__ibm128|__builtin_va_list|__gnuc_va_list|_Imaginary|__ptr32|__ptr64|__w64|__unaligned)$|^__\w*_t$/;
/** C++'s source files: a definition in one is never a C call's target, and blocks one elsewhere. */
const isCppSource = (path: string) => /\.(?:cc|cpp|cxx|c\+\+)$/i.test(path) || /\.C$/.test(path);

type DefsOf = (name: string) => Macro[] | undefined;
/** What a declaration's specifiers make it: true, false, or null where configurations differ or a macro is unknown. */
export type Spec = { isStatic: boolean | null; isInline: boolean | null; weak: boolean | null };
export type Definition = { path: string; decl: Decl };

/** Past this depth of specifier macros a word is unknown. It ends a cycle of macros; no test nests one in another and the corpus follows none, so six is an assumption. */
const SPECIFIER_DEPTH = 6;

/** Null where a word in the expansion is no macro the reads define, nor one that changes nothing there. */
const weakOf = (name: string, defsOf: DefsOf, depth = 0): boolean | null => {
    const defs = defsOf(name);
    if (!defs || depth > SPECIFIER_DEPTH) return null;
    if (defs.some((m) => WEAK.test(m.body))) return true;
    const inner = defs.flatMap((m) => {
        const params = new Set(m.params ?? []);
        const { outside, inside } = attributeSplit(m.body);
        // A word inside an attribute is the attribute's own, unless a macro writes it.
        return [...outside, ...inside.filter((x) => defsOf(x))].filter((w) => !params.has(w) && !AFTER_DECLARATOR.has(w)).map((w) => weakOf(w, defsOf, depth + 1));
    });
    if (inner.includes(true)) return true;
    return inner.includes(null) ? null : false;
};

const linkageWord = (w: string): "static" | "inline" | null => {
    if (w === "static") return "static";
    return INLINE.test(w) ? "inline" : null;
};
const product = (options: readonly Set<string>[], more: readonly Set<string>[]): Set<string>[] => options.flatMap((o) => more.map((i) => new Set([...o, ...i])));
const heldBy = (options: readonly Set<string>[], word: string): boolean | null => {
    if (options.every((o) => o.has(word))) return true;
    return options.some((o) => o.has(word)) ? null : false;
};

const writtenWeak = (d: Decl, options: readonly Set<string>[]): boolean | null => {
    if (d.weak || options.some((o) => o.has("weak"))) return true;
    return options.some((o) => o.has("weak?")) ? null : false;
};

/** What a specifier macro may expand to, in each of its definitions read: `static`, `inline`, a weak or alias attribute (`weak?` where a macro in one may write it); null when a word in it is unknown. */
const expansions = (name: string, depth: number, defsOf: DefsOf, isType: (name: string) => boolean): Set<string>[] | null => {
    const defs = defsOf(name);
    if (!defs || depth > SPECIFIER_DEPTH) return null;
    const optionsOf = (m: Macro): Set<string>[] | null => {
        if (m.params) return null;
        // Attributes are read for weak and alias words, and for macros that may write one; nothing else in them matters.
        const { outside, inside } = attributeSplit(m.body);
        const weak = inside.filter((w) => defsOf(w)).map((w) => weakOf(w, defsOf, depth + 1));
        const words = new Set([...(WEAK.test(m.body) ? ["weak"] : []), ...weak.flatMap((x) => (x === false ? [] : [x ? "weak" : "weak?"]))]);
        const each = mapAllOrNull(outside, (w): Set<string>[] | null => {
            const word = linkageWord(w);
            if (word) return [new Set([word])];
            // A type's name: a keyword's, a compiler's own, a typedef the C library reserves (`size_t`), or one the reads declare as no macro.
            if (NEUTRAL.has(w) || RESERVED_TYPE.test(w) || (!defsOf(w) && !reserved(w) && (/_t$/.test(w) || isType(w)))) return [new Set()];
            return expansions(w, depth + 1, defsOf, isType);
        });
        return each && each.reduce(product, [words]);
    };
    return mapAllOrNull(defs, optionsOf)?.flat() ?? null;
};


export const createLinkage = (r: Reads, tus: Tus, declared: Declared) => {
    const { byPath, decls } = r;

    /**
     * A declaration's `static`, `inline` and weakness, its specifier macros expanded, the identifier read as its type
     * too where it is a macro; a macro after a function's declarator must expand to no weak, alias or asm attribute,
     * and to no word the reads don't define (a system header's `__weak_symbol`): such a word leaves it unknown.
     */
    const specOf = (d: Decl, scope?: string): Spec => {
        const defsOf: DefsOf = scope ? (m) => tus.tuMacros(scope).defs.get(m) : tus.lookupAll;
        /**
         * A word a specifier macro writes that no macro of the unit defines, and that changes nothing: a typedef the
         * unit declares, or a name a header of it read as text alone mentions in its code; else any word not reserved
         * to the implementation, where the unit's includes all resolve to files read or to system headers, none of
         * which may define it (`reserved.ts`): only the command line could make it a macro.
         */
        const isType = (w: string) => {
            if (!scope) return false;
            if (declared.tuDecls(scope, w).found.some((x) => x.decl.kind === "typedef") || declared.mentionedInText(scope, w)) return true;
            const tu = tus.tuOf(scope);
            return tu.unread.length === 0 && tu.lenient.length === 0 && !tus.systemMacroName(scope, w);
        };
        const macros = [...d.specMacros, ...(d.typeName && defsOf(d.typeName) ? [d.typeName] : [])];
        const options = mapAllOrNull(macros, (m) => expansions(m, 0, defsOf, isType))?.reduce(product, [new Set<string>()]);
        if (!options) return { isStatic: d.isStatic || null, isInline: d.isInline || null, weak: d.weak || null };
        const weak = d.trailing.reduce<boolean | null>((w, m) => {
            if (w === true) return true;
            const after = weakOf(m, defsOf);
            return after === false ? w : after;
        }, writtenWeak(d, options));
        return { isStatic: d.isStatic || heldBy(options, "static"), isInline: d.isInline || heldBy(options, "inline"), weak };
    };

    /** A C file's definition is external where every declaration in its own unit says it isn't static; null where one can't be told. */
    const externalInUnit = (path: string, name: string): boolean | null => {
        const own = declared.tuDecls(path, name);
        if (own.doubt) return null;
        const linkage = own.found.map((x) => specOf(x.decl, path).isStatic);
        if (linkage.includes(true)) return false;
        return linkage.includes(null) ? null : true;
    };

    /** Null where the linkage can't be told, or where the file may define the name in a way the reads don't show. */
    const externalIn = (path: string, name: string): Definition[] | null => {
        const f = byPath.get(path);
        if (!f) {
            const defs = declared.textDefined(path);
            return defs.names.has(name) || mayWrite(defs.writes, name) ? null : [];
        }
        if (declared.mayDefine(f, name)) return null;
        const defs = (decls(f).byName.get(name) ?? []).filter((d) => d.def >= 0 && d.kind === "function");
        if (defs.length === 0) return [];
        if (isCppSource(path)) return null;
        const isC = C_SOURCE.test(path);
        const found = mapAllOrNull(defs, (d): Definition[] | null => {
            const spec = specOf(d, isC ? path : undefined);
            if (spec.isStatic === true) return [];
            if (spec.isStatic === null) return null;
            // A header's: one each unit including it makes, unless inline.
            const external = isC ? externalInUnit(path, name) : spec.isInline !== true;
            if (external === null) return null;
            return external ? [{ path, decl: d }] : [];
        });
        return found?.flat() ?? null;
    };

    /**
     * Null when one can't be told, or when a file read may define the name in a way the reads don't show: a file read as
     * text alone (the parser rejected it) that names it, a macro's use, an error.
     */
    const externalOf = memoize(
        (name: string): Definition[] | null =>
            mapAllOrNull(
                [...r.read].filter((path) => SOURCE.test(path)),
                (path) => externalIn(path, name)
            )?.flat() ?? null
    );

    return { specOf, externalOf };
};
