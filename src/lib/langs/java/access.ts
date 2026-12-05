import { keyOfRef, pkgOf, topOfType, type JFile, type JType } from "./files.ts";
import type { Lib } from "./library.ts";
import type { Access } from "./nodes.ts";
import { classAround } from "./scopes.ts";
import { stronger, type Fit } from "./static-types.ts";
import { closureOf } from "./type-names.ts";

/** `self`: `this`, `super` or none written, `view` the class whose code it is; `type`: a static call. */
export type Recv = { kind: "self"; view: JType | null } | { kind: "type" } | { kind: "expr"; type: JType | Lib };

/**
 * JLS 6.6: a protected member of another package is reached only from a subclass's body, and an instance one there
 * only through that subclass's own instance or an expression of its type (JLS 6.6.2).
 */
export const access = (jf: JFile, n: number, m: { access: Access; owner: JType | Lib; isStatic: boolean }, recv: Recv): Fit => {
    if (m.access === "public") return "yes";
    if (m.access === "private") {
        const here = classAround(jf, n);
        return m.owner.k !== "lib" && here !== null && topOfType(here) === topOfType(m.owner) ? "yes" : "no";
    }
    if (pkgOf(m.owner) === jf.pkg) return "yes";
    if (m.access === "package") return "no";
    const owner = keyOfRef(m.owner);
    const fitIn = (S: JType): Fit => {
        const c = closureOf(S);
        if (!c.keys.has(owner)) return c.complete ? "no" : "maybe";
        if (m.isStatic || recv.kind !== "expr") return "yes";
        const q = closureOf(recv.type);
        if (q.keys.has(keyOfRef(S))) return "yes";
        return q.complete ? "no" : "maybe";
    };
    const fitFrom = (S: JType | null): Fit => {
        if (!S) return "no";
        const here = fitIn(S);
        return here === "yes" ? here : stronger(here, fitFrom(S.outer));
    };
    return fitFrom(classAround(jf, n));
};

export const importable = (jf: JFile, m: { access: Access; owner: JType | Lib }): boolean => m.access === "public" || (m.access !== "private" && pkgOf(m.owner) === jf.pkg);
