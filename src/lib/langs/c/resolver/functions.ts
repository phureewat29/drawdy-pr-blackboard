import type { RulesFile } from "../../../engine/rule-table.ts";
import { firstResult } from "../../../core/lists.ts";
import { ancestorOfType, child, subtree, textOf, type Flat } from "../../../engine/syntax.ts";
import { memoize, once, takeWhile } from "../../../../vendor/es-toolkit.ts";
import { argumentsAt, called, calledWrites, declaresArgument, IDENT, KEYWORDS, mayWrite, tokenize, writesOf, type Reacher, type Writes } from "../expand.ts";
import { INCLUDES, passesArgument, spansOutside } from "../preproc.ts";
import { reserved } from "../reserved.ts";
import type { Declared } from "./declared.ts";
import type { Reads } from "./reads.ts";
import type { Reason } from "./reasons.ts";
import { cmp, type Tus } from "./tu.ts";

/** A placeholder for the argument that holds the call, while a macro's use around it is expanded. */
const HOLE = "\u0001";
/** Words before a name that make it a tag's, not a call's. */
const TAGS = new Set(["struct", "union", "enum"]);
/** Where a name in a function is one it declares: a declarator, a parameter (a K&R one's list too), an enumerator, a typedef. */
const DECLARATOR_PARENTS = new Set(["init_declarator", "pointer_declarator", "array_declarator", "function_declarator", "parenthesized_declarator", "attributed_declarator", "parameter_declaration", "parameter_list", "declaration", "enumerator", "type_definition", "field_declaration", "optional_parameter_declaration", "reference_declarator"]);

/** `unknown`: a call to a name the reads don't declare, or one alone as a statement. A macro's `args` are token ranges, `argAt` offsets. */
type Event =
    | { kind: "include"; start: number; end: number }
    | { kind: "unknown"; name: string; start: number; end: number; toks: string[] }
    | { kind: "macro"; name: string; start: number; end: number; toks: string[]; args: [number, number][]; argAt: [number, number][]; alias: boolean; writes: () => Writes };
type MacroUse = Extract<Event, { kind: "macro" }>;

const FUNCTION_DEFINITION: ReadonlySet<string> = new Set(["function_definition"]);

export const enclosingFunction = (t: Flat, n: number): number => ancestorOfType(t, n, FUNCTION_DEFINITION);

const nameOf = (t: Flat, fn: number): number => nameIn(t, child(t, fn, "declarator"));
const nameIn = (t: Flat, x: number): number => (x < 0 || t.type[x] === "identifier" ? x : nameIn(t, child(t, x, "declarator")));

/** Where a declarator's name is no name it declares: an initializer's, a call's, an array's size, an argument. */
const NOT_DECLARING = new Set(["value", "function", "size", "argument"]);

const declaresHere = (t: Flat, i: number): boolean => {
    const p = t.parent[i];
    // A K&R definition's parameter, `int k(helper)`, reads as an unnamed parameter of type `helper`.
    if (t.type[i] === "type_identifier" && t.field[i] === "type" && t.type[p] === "parameter_declaration" && child(t, p, "declarator") < 0) return true;
    // A local typedef's name is a type_identifier: `typedef int f; f(x);` declares x.
    if (t.type[i] !== "identifier" && !(t.type[i] === "type_identifier" && t.field[i] === "declarator")) return false;
    return DECLARATOR_PARENTS.has(t.type[p]) && !NOT_DECLARING.has(t.field[i]);
};

/** Its parameters, locals, nested functions and enumerators, and every name an ERROR node in it holds; its own name aside. */
const ownNamesOf = (t: Flat, fn: number): Set<string> => {
    const own = nameOf(t, fn);
    const inside = subtree(t, fn).filter((i) => i !== fn && i !== own);
    const inErrors = inside.filter((i) => t.type[i] === "ERROR").flatMap((i) => textOf(t, i).match(/[A-Za-z_]\w*/g) ?? []);
    return new Set([...inErrors, ...inside.filter((i) => declaresHere(t, i)).map((i) => textOf(t, i))]);
};

/** What an object-like macro that names a function writes, called with these arguments (`FREE(p)` for `#define FREE jv_mem_free`): it is a function's call. */
const aliasWrites = (toks: readonly string[], reach: Reacher): Writes => writesOf(toks.slice(1), reach, calledWrites(toks[0], reach));

const afterUnknown = (e: Extract<Event, { kind: "unknown" }>, around: boolean, name: string): Reason | null => {
    if (around) return "inUnknownCall";
    // A call before, with the name among its arguments, or a name alone as a statement, may declare it.
    return e.toks.includes(name) || e.toks.length === 1 ? "afterUnknown" : null;
};


export const createFunctions = (r: Reads, tus: Tus, declared: Declared) => {
    const ownNames = memoize((f: RulesFile) => memoize((fn: number) => ownNamesOf(f.flat, fn)), { cache: new WeakMap() });
    const declaresOwn = (f: RulesFile, fn: number, name: string): boolean => ownNames(f)(fn).has(name);

    const isDeclared = (f: RulesFile, fn: number, name: string): boolean => declaresOwn(f, fn, name) || declared.tuDecls(f.path, name).found.length > 0 || declared.mentionedInText(f.path, name);

    /**
     * What a function holds before and around its calls: each `#include`; each use of a macro the unit may see (a
     * function-like one with its arguments); each call to a name that is no keyword, no C library name, and declared
     * neither in the unit nor in the function, and each such name standing alone as a statement (a macro of a header
     * the reads don't have).
     */
    const eventsOf = memoize(
        (f: RulesFile) =>
            memoize((fn: number): Event[] => {
                const t = f.flat;
                const own = nameOf(t, fn);
                // From the function's name on: its parameters and K&R declarations hold uses too.
                const from = own >= 0 ? t.end[own] : t.start[fn];
                const to = t.end[fn];
                const visible = tus.tuMacros(f.path);
                const inside = r.pre(f.path).directives.filter((d) => d.start >= from && d.start < to);
                const includes: Event[] = inside.filter((d) => INCLUDES.test(d.name)).map((d) => ({ kind: "include", start: d.start, end: d.end }));
                const toks = spansOutside(inside, from, to).flatMap(([a, b]) => tokenize(t.text, a, b));
                const strings = toks.map((x) => x.tok);
                const endOf = (i: number) => (i < toks.length ? toks[i].at : to);
                const useAt = (i: number) => {
                    const args = strings[i + 1] === "(" ? argumentsAt(strings, i + 1) : null;
                    const end = strings[i + 1] !== "(" ? i + 1 : (args?.end ?? toks.length);
                    return { name: strings[i], start: toks[i].at, end: endOf(end), toks: strings.slice(i, end), args };
                };
                const macroAt = (i: number): MacroUse => {
                    const use = useAt(i);
                    const defs = visible.defs.get(use.name) ?? [];
                    const alias = strings[i + 1] === "(" && defs.every((m) => !m.params && IDENT.test(m.body.trim())) && called(strings, i);
                    const writes = once(() => (alias ? aliasWrites(use.toks, tus.reachOf(f.path)) : writesOf(use.toks, tus.reachOf(f.path))));
                    const args = use.args?.args ?? [];
                    return { kind: "macro", name: use.name, start: use.start, end: use.end, toks: use.toks, args: args.map(([a, b]): [number, number] => [a - i, b - i]), argAt: args.map(([a, b]): [number, number] => [endOf(a), endOf(b)]), alias, writes };
                };
                const eventAt = (tok: string, i: number): Event | null => {
                    if (!IDENT.test(tok) || strings[i - 1] === "." || strings[i - 1] === "->" || KEYWORDS.has(tok)) return null;
                    const call = strings[i + 1] === "(";
                    const defs = visible.defs.get(tok) ?? [];
                    if (defs.length > 0) return call || defs.some((m) => !m.params) ? macroAt(i) : null;
                    if (reserved(tok) || TAGS.has(strings[i - 1])) return null;
                    if (!visible.names.has(tok) && isDeclared(f, fn, tok) && !tus.systemMacroName(f.path, tok)) return null;
                    // A name standing alone as a statement, `HOOKS;`, is no C but a macro's use.
                    const alone = !call && (strings[i + 1] === ";" || strings[i + 1] === "}") && /^(?:[;{})]|else|do)$/.test(strings[i - 1] ?? ";");
                    if (!call && !alone) return null;
                    const { name, start, end, toks: used } = useAt(i);
                    return { kind: "unknown", name, start, end, toks: used };
                };
                const uses = strings.map(eventAt).filter((e) => e !== null);
                return [...includes, ...uses].sort((a, b) => a.start - b.start);
            }),
        { cache: new WeakMap() },
    );

    const inMacroUse = (e: MacroUse, at: number, name: string, path: string): Reason | null => {
        const k = e.argAt.findIndex(([a, b]) => at >= a && at < b);
        if (k < 0) return "inMacroUse";
        const [a, b] = e.args[k];
        const holed = [...e.toks.slice(0, a), HOLE, ...e.toks.slice(b)];
        const reach = tus.reachOf(path);
        // An alias called is a function's call: its arguments are passed on as they are.
        if (e.alias) return mayWrite(aliasWrites(holed, reach), name) ? "inMacroArguments" : null;
        const visible = tus.tuMacros(path);
        if (!passesArgument(visible.defs.get(e.name) ?? [], k, (m) => (visible.names.has(m) ? (visible.defs.get(m) ?? []) : undefined))) return "inMacroArguments";
        if (mayWrite(writesOf(holed, reach), name)) return "inMacroArguments";
        // A macro that writes the argument as a declarator (`DEF(sig) int sig { … }`) makes the name a definition, not a call.
        return declaresArgument(e.name, k, reach.lookup) ? "inMacroDeclarator" : null;
    };

    const inFunction = (f: RulesFile, fn: number, at: number, name: string): Reason | null => {
        const tu = tus.tuOf(f.path);
        const unreadBefore = tu.unread.some((k) => cmp(k, [at]) < 0) || tu.lenient.some((k) => cmp(k, [at]) < 0);
        const reasonOf = (e: Event): Reason | null => {
            const around = at < e.end;
            switch (e.kind) {
                case "include":
                    return "includeBefore";
                case "unknown":
                    return unreadBefore || tus.systemMacroName(f.path, e.name) ? afterUnknown(e, around, name) : null;
                case "macro":
                    if (around) return inMacroUse(e, at, name, f.path);
                    return mayWrite(e.writes(), name) ? "afterMacro" : null;
            }
        };
        // Events run in order: only those before the call can say anything.
        return firstResult(takeWhile(eventsOf(f)(fn), (e) => e.start < at), reasonOf) ?? null;
    };

    return { declaresOwn, inFunction };
};
