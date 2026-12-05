/** Where a Python file's code may change `sys.path`, which decides where an absolute import is read from: an import that may run after the change names nothing. */

import { memoize, once } from "../../../vendor/es-toolkit.ts";
import { child, findNode, namedChildren, nodesWhere, subtree, textOf, type Flat } from "../../engine/syntax.ts";
import { wordSet } from "../../core/text.ts";
import { importList } from "./imports.ts";

/** Builtins that read their arguments and keep no hold of them. */
const READERS = wordSet("print len list tuple sorted str repr any all enumerate iter set frozenset reversed id type isinstance");

/** Where a file's code first changes `sys.path`, or might, or -1. */
export const firstPathChange = (t: Flat): number => {
    // A star import, or a write through `globals()`, `vars()` or `setattr`, may give any builtin's name another meaning unseen.
    const hides = (x: number): boolean => {
        const f = t.type[x] === "call" ? child(t, x, "function") : -1;
        return t.type[x] === "wildcard_import" || (f >= 0 && t.type[f] === "identifier" && /^(?:globals|vars|setattr)$/.test(textOf(t, f)));
    };
    const namesHidden = once((): boolean => findNode(t, hides) >= 0);
    const calledOnly = memoize((name: string): boolean => findNode(t, (x) => t.type[x] === "identifier" && textOf(t, x) === name && !(t.type[t.parent[x]] === "call" && t.field[x] === "function")) < 0);
    const reads = (fn: number): boolean => fn >= 0 && t.type[fn] === "identifier" && READERS.has(textOf(t, fn)) && !namesHidden() && calledOnly(textOf(t, fn));
    const imported = importList(t);
    // The local names of `import m as x` and `from m import x as y` (`sys` taken from any module: `from os import sys`).
    const localsOf = (name: string) => imported.filter((i) => (i.name ?? i.spec) === name && i.local).map((i) => i.local);
    const sysNames = new Set(["sys", ...localsOf("sys")]);
    const siteNames = new Set(["site", ...localsOf("site")]);
    const isSys = (e: number) => e >= 0 && ((t.type[e] === "identifier" && sysNames.has(textOf(t, e))) || (t.type[e] === "attribute" && textOf(t, child(t, e, "attribute")) === "sys"));
    const isSysPath = (e: number) => e >= 0 && t.type[e] === "attribute" && isSys(child(t, e, "object")) && textOf(t, child(t, e, "attribute")) === "path";
    const pathIn = (names: ReadonlySet<string>) => (e: number) => isSysPath(e) || (e >= 0 && t.type[e] === "identifier" && names.has(textOf(t, e)));
    // A name the list is assigned to, and one that name is: `search = sys.path`. Each round adds the names assigned one known.
    const assignments = nodesWhere(t, (n) => t.type[n] === "assignment");
    const withAliases = (names: ReadonlySet<string>): ReadonlySet<string> => {
        const fresh = assignments.flatMap((n) => {
            const left = child(t, n, "left");
            return left >= 0 && t.type[left] === "identifier" && !names.has(textOf(t, left)) && pathIn(names)(child(t, n, "right")) ? [textOf(t, left)] : [];
        });
        return fresh.length > 0 ? withAliases(new Set([...names, ...fresh])) : names;
    };
    // `from sys import path`, or `*`, whose `path` is the one that matters.
    const isPath = pathIn(withAliases(new Set(imported.filter((i) => i.level === 0 && i.spec === "sys" && (i.name === "*" || i.name === "path")).map((i) => (i.name === "*" ? "path" : i.local)))));
    // A method on the list, the list handed to a call (`prepend(sys.path, ...)`), `site.addsitedir`.
    const callChanges = (n: number): boolean => {
        if (t.type[n] !== "call") return false;
        const fn = child(t, n, "function");
        const obj = fn >= 0 && t.type[fn] === "attribute" ? child(t, fn, "object") : -1;
        const attr = fn >= 0 && t.type[fn] === "attribute" ? textOf(t, child(t, fn, "attribute")) : "";
        const args = child(t, n, "arguments");
        const passed = args >= 0 && namedChildren(t, args).some((a) => isPath(a) || ((t.type[a] === "keyword_argument" || t.type[a] === "list_splat" || t.type[a] === "parenthesized_expression") && namedChildren(t, a).some(isPath)));
        return isPath(obj) || (passed && !reads(fn)) || (attr === "addsitedir" && t.type[obj] === "identifier" && siteNames.has(textOf(t, obj)));
    };
    const assignmentChanges = (n: number): boolean => {
        const ty = t.type[n];
        if (ty !== "assignment" && ty !== "augmented_assignment") return false;
        const left = child(t, n, "left");
        return isSysPath(left) || (ty === "augmented_assignment" && isPath(left)) || (left >= 0 && t.type[left] === "subscript" && isPath(child(t, left, "value")));
    };
    const deleteChanges = (n: number): boolean => t.type[n] === "delete_statement" && subtree(t, n).slice(1).some((x) => isSysPath(x) || (t.type[x] === "subscript" && isPath(child(t, x, "value"))));
    // Nodes start in pre-order, so the first to change it starts first.
    const first = findNode(t, (n) => callChanges(n) || assignmentChanges(n) || deleteChanges(n));
    return first >= 0 ? t.start[first] : -1;
};
