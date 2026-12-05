import { uniq } from "../../../vendor/es-toolkit.ts";
import { child, namedChildren, textOf } from "../../engine/syntax.ts";
import { ASSERT_CLASSES, BUILTINS, PHPUNIT } from "./builtins.ts";
import type { Classes } from "./classes.ts";
import type { Declaration, Files, PFile } from "./files.ts";
import { callName } from "./narrowing.ts";
import { classNameNode, nameText } from "./nodes.ts";
import { inNamespace, spaceAt } from "./outline.ts";

/** The full names a function call may mean, in PHP's order. */
const functionNames = (text: string, ns: string, alias: string | undefined): string[] => {
    if (text.startsWith("\\")) return [text.slice(1)];
    if (text.includes("\\")) return [inNamespace(ns, text)];
    if (alias) return [alias];
    return uniq([inNamespace(ns, text), text]);
};

/** Whether a declaration takes the argument at a position (or of a name) by reference; undefined past its parameters. */
const paramByRef = (g: PFile, decl: number, i: number, label: string): boolean | undefined => {
    if (g.t.errors > 0) return true;
    const ps = namedChildren(g.t, child(g.t, decl, "parameters"));
    const last = ps[ps.length - 1];
    const positional = ps[i] ?? (g.t.type[last] === "variadic_parameter" ? last : undefined);
    const p = label ? ps.find((x) => textOf(g.t, child(g.t, x, "name")) === `$${label}`) : positional;
    return p === undefined ? undefined : child(g.t, p, "reference_modifier") >= 0;
};

/** Past its parameters a function takes no argument by reference, but one passed by a name it doesn't declare may be. */
export const byRefAt = (g: PFile, decl: number, i: number, label: string): boolean => paramByRef(g, decl, i, label) ?? label !== "";

/** An override may add parameters, so past a method's own, an argument may be taken by reference. */
export const methodByRefAt = (g: PFile, decl: number, i: number, label: string): boolean => paramByRef(g, decl, i, label) ?? true;

export const createCallees = (fx: Files, { fullName }: Classes) => {
    /** The declarations a call's name finds in the files read, else PHP's own function's by-reference position; undefined for a callable value's call or an unknown function. */
    const functionOf = (pf: PFile, call: number): Declaration[] | number | undefined => {
        const t = pf.t;
        const f = child(t, call, "function");
        if (classNameNode(t, f) < 0) return undefined;
        const text = nameText(t, f).toLowerCase();
        const names = functionNames(text, spaceAt(pf.o, t.start[call]).ns.toLowerCase(), pf.o.functions.get(text));
        const declared = names.find((name) => fx.functions.has(name));
        // PHP's own function: a namespace's function of its name in a file not read is taken not to shadow it.
        return declared === undefined ? BUILTINS.get(names[names.length - 1]) : fx.functions.get(declared);
    };

    /** Assertion APIs take their arguments by value and narrow only as `narrowing.ts` reads. */
    const isAssertionApi = (pf: PFile, call: number): boolean => {
        const s = child(pf.t, call, "scope");
        return PHPUNIT.has(callName(pf.t, call)) || (s >= 0 && ASSERT_CLASSES.has(fullName(pf, nameText(pf.t, s), s).toLowerCase()));
    };

    return { functionOf, isAssertionApi };
};
