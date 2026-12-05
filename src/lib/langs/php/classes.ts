import { lookup } from "../../core/maps.ts";
import type { ModuleContext } from "../../engine/pack.ts";
import { ancestorOfType, namedChildren, textOf } from "../../engine/syntax.ts";
import { classFiles, prefixesOf } from "./composer.ts";
import type { Files, PClass, PFile } from "./files.ts";
import { CLASS_KINDS, classNameNode, nameText } from "./nodes.ts";
import { inNamespace, spaceAt } from "./outline.ts";

/** Who calls: a class, none (a function or the file's code), or "?" for a closure's or a trait's code, whose class isn't known. */
export type Scope = PClass | null | "?";

/** Code whose class isn't known: a closure's (`Closure::bind` rebinds its `$this`) or an anonymous class's. */
const UNBOUND: ReadonlySet<string> = new Set(["anonymous_function", "arrow_function", "anonymous_class"]);

const SCOPES: ReadonlySet<string> = new Set([...UNBOUND, "function_definition", ...CLASS_KINDS.keys()]);

export type Classes = ReturnType<typeof createClasses>;

export const createClasses = (fx: Files, ctx: ModuleContext, miss?: (path: string) => void) => {
    const composer = prefixesOf(ctx.text("composer.json"));

    /**
     * A class by its full name, from its own file or the file Composer loads, and only when that one file read
     * declares it, at its top. A file parsed with errors may hide a member or misplace a namespace.
     */
    const classByName = (from: PFile, fqn: string): PClass | null => {
        const all = fx.classes.get(fqn.toLowerCase()) ?? [];
        const own = all.filter((c) => c.file === from);
        const sure = (cs: PClass[], g: PFile) => (cs.length === 1 && cs[0].file === g && cs[0].d.top && g.t.errors === 0 ? cs[0] : null);
        if (own.length > 0) return sure(own, from);
        const path = classFiles(composer, fqn).find((p) => ctx.exists(p) !== false);
        if (path === undefined) return null;
        const g = fx.pfiles.get(path);
        if (g) return sure(all, g);
        miss?.(path);
        return null;
    };

    /** A trait's `$this` is the class using it, so a trait's code is "?". */
    const scopeOf = (pf: PFile, n: number): Scope => {
        const x = ancestorOfType(pf.t, n, SCOPES);
        const c = pf.classes.get(x);
        if (c) return c.d.kind === "trait" ? "?" : c;
        return x >= 0 && UNBOUND.has(pf.t.type[x]) ? "?" : null;
    };

    const selfAt = (pf: PFile, n: number): PClass | null => {
        const s = scopeOf(pf, n);
        return s === "?" ? null : s;
    };

    /** A class's parent: undefined when it has none, null when it isn't known. */
    const parentOf = (c: PClass): PClass | null | undefined => {
        if (c.d.parents.length === 0) return undefined;
        const p = classAt(c.file, c.d.parents[0]);
        return p?.d.kind === "class" ? p : null;
    };

    const parentClass = (c: PClass | null): PClass | null => (c && parentOf(c)) ?? null;

    const classAt = (pf: PFile, n: number): PClass | null => classNamed(pf, nameText(pf.t, n), n);

    const classNamed = (pf: PFile, text: string, n: number): PClass | null => {
        const word = text.toLowerCase();
        if (word === "self" || word === "static") return selfAt(pf, n);
        if (word === "parent") return parentClass(selfAt(pf, n));
        return classByName(pf, fullName(pf, text, n));
    };

    /** Only a `use` written before the name applies. */
    const fullName = (pf: PFile, text: string, n: number): string => {
        if (text.startsWith("\\")) return text.slice(1);
        const space = spaceAt(pf.o, pf.t.start[n]);
        const [first, ...rest] = text.split("\\");
        const use = space.uses.find((u) => u.alias === first.toLowerCase() && u.at < pf.t.start[n]);
        if (use) return [use.target, ...rest].join("\\");
        return inNamespace(space.ns, text);
    };

    /** `static` in a member's type is the receiver's class; `self` and `parent` come from the declaring class. */
    const SPECIAL_TYPES = lookup<(self: PClass | null, statik: PClass | null) => PClass | null>({
        self: (self) => self,
        static: (_, statik) => statik,
        parent: (self) => parentClass(self),
    });

    const typeName = (pf: PFile, n: number, self: PClass | null, statik: PClass | null): PClass | null => {
        const t = pf.t;
        const ty = t.type[n];
        if (ty === "optional_type") return typeName(pf, namedChildren(t, n)[0] ?? -1, self, statik);
        if (ty === "union_type") {
            const parts = namedChildren(t, n).filter((c) => textOf(t, c).toLowerCase() !== "null");
            return parts.length === 1 ? typeName(pf, parts[0], self, statik) : null;
        }
        const name = ty === "named_type" ? classNameNode(t, n) : -1;
        if (name < 0) return null;
        return (SPECIAL_TYPES(nameText(t, name).toLowerCase()) ?? (() => classAt(pf, name)))(self, statik);
    };

    return { classByName, scopeOf, selfAt, parentOf, classAt, classNamed, fullName, typeName };
};
