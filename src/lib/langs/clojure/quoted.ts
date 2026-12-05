import { textOf, type Flat } from "../../engine/syntax.ts";
import { formsOf, plainName, symOf, type Platform, type Sym } from "./forms.ts";

export const NS_LOOKUPS: ReadonlySet<string> = new Set(["the-ns", "find-ns", "create-ns"]);

/** `clojure.lang.RT/var` and `clojure.lang.Var/find` find a var by its name as `find-var` does. */
export const javaFinds = (s: Sym | null): boolean => !!s && s.ns !== null && ((s.name === "var" && /(^|\.)RT$/.test(s.ns)) || (s.name === "find" && /(^|\.)Var$/.test(s.ns)));

export const symbolOf = (text: string): Sym => {
    const i = text.indexOf("/");
    return i > 0 && i < text.length - 1 ? { ns: text.slice(0, i), name: text.slice(i + 1) } : { ns: null, name: text };
};

export const quotedNames = (t: Flat, p: Platform) => {
    const listOf = (x: number | undefined): number[] => (x === undefined || t.type[x] !== "list_lit" ? [] : formsOf(t, x, p));

    /** `'x`, `(with-meta 'x …)`. */
    const quotedName = (x: number | undefined): Sym | null => {
        if (x === undefined) return null;
        const vs = formsOf(t, x, p);
        if (t.type[x] === "quoting_lit") return symOf(t, vs[0] ?? -1);
        return t.type[x] === "list_lit" && plainName(t, vs[0]) === "with-meta" ? quotedName(vs[1]) : null;
    };

    const strOf = (x: number | undefined): string | null => {
        const text = x === undefined || t.type[x] !== "str_lit" ? "" : textOf(t, x);
        return /^"[^"\\]*"$/.test(text) ? text.slice(1, -1) : null;
    };

    /** A quoted symbol, or one built of strings (`(symbol "app.m" "x")`, `(symbol "app.m/x")`); `*` for a name not written out. */
    const nameOf = (x: number | undefined): Sym | null => {
        const q = quotedName(x);
        if (q) return q;
        const vs = listOf(x);
        if (plainName(t, vs[0]) !== "symbol") return null;
        const a = strOf(vs[1]);
        if (a === null) return vs.length === 2 ? quotedName(vs[1]) : null;
        return vs.length > 2 ? { ns: a, name: strOf(vs[2]) ?? "*" } : symbolOf(a);
    };

    /** `'app.m`, `(symbol "app.m")`, `(the-ns 'app.m)`, `(find-ns 'app.m)`. */
    const nsNamed = (x: number | undefined): string | null => {
        const q = nameOf(x);
        if (q) return q.ns === null && q.name !== "*" ? q.name : null;
        const vs = listOf(x);
        return NS_LOOKUPS.has(plainName(t, vs[0]) ?? "") ? nsNamed(vs[1]) : null;
    };

    /** `#'x`, `(resolve 'x)`, `(clojure.lang.RT/var "app.m" "x")`; `*` for any var of a namespace (`(ns-resolve 'app.m n)`); undefined for a namespace (`*ns*`). */
    const varOf = (x: number): Sym | null | undefined => {
        const vs = formsOf(t, x, p);
        if (t.type[x] === "var_quoting_lit") return symOf(t, vs[0] ?? -1);
        const h = t.type[x] === "list_lit" ? plainName(t, vs[0]) : plainName(t, x);
        switch (h) {
            case "*ns*":
            case "the-ns":
            case "find-ns":
            case "create-ns":
                return undefined;
            case "var":
                return symOf(t, vs[1] ?? -1);
            case "ns-resolve": {
                const named = nsNamed(vs[1]);
                return named === null ? null : { ns: named, name: nameOf(vs[2])?.name ?? "*" };
            }
            case "resolve":
            case "requiring-resolve":
            case "find-var":
                return nameOf(vs[1]);
        }
        if (t.type[x] !== "list_lit" || !javaFinds(symOf(t, vs[0] ?? -1))) return null;
        const a = strOf(vs[1]);
        return a !== null && vs.length > 2 ? { ns: a, name: strOf(vs[2]) ?? "*" } : nameOf(vs[1]);
    };

    return { quotedName, strOf, nsNamed, varOf };
};

export type QuotedNames = ReturnType<typeof quotedNames>;
