import type { RulesFile, RulesSite } from "../../engine/rule-table.ts";
import { named, type Named, type Resolver } from "../../engine/pack.ts";
import { nameText } from "./nodes.ts";
import { spaceAt } from "./outline.ts";
import type { PFile } from "./files.ts";
import { unitOf } from "./members.ts";
import { createProgram, type Program } from "./program.ts";
import { siteNode } from "./rules.ts";

const resolveSite = (p: Program, pf: PFile, s: RulesSite): Named => {
    const t = pf.t;
    if (s.ref === "import") return named(p.classByName(pf, spaceAt(pf.o, s.start).uses.find((u) => u.node === s.node)?.target ?? "")?.unit, s.ref);
    const e = siteNode(t, s.node);
    const host = t.parent[e];
    if (t.field[e] === "name") {
        const c = p.callOf(pf, host);
        return named(c ? unitOf(c.r) : undefined, s.ref);
    }
    // A function call names nothing: a namespace's call may fall back to a global function at run time, and only a `files` autoload or a `require` loads a function's file.
    if (t.field[e] === "function") return [];
    // `self`, `static` and `parent` name the class the code is in, or its parent: no line of their own.
    const special = /^(self|static|parent)$/i.test(nameText(t, e));
    if (t.type[host] !== "object_creation_expression") return special ? [] : named(p.classAt(pf, e)?.unit, s.ref);
    // `new C(…)`: the class, and the constructor it runs; its class's card stands for it where it has none.
    const c = p.createdAt(pf, host);
    if (!c) return [];
    const type = special ? [] : named(c.unit, "type");
    const ctor = p.constructorOf(c, p.scopeOf(pf, host));
    const u = ctor && ("m" in ctor ? unitOf(ctor) : ctor.unit);
    return [...type, ...named(u, "call", c.unit)];
};

/** A file parsed with errors names nothing: a gap may hide a `use`, a namespace or a write. */
const readable = (p: Program, f: RulesFile): PFile | undefined => (f.flat.errors === 0 ? p.pfileOf(f) : undefined);

const program: Resolver["program"] = (files, ctx) => {
    const p = createProgram(files, ctx);
    return (f, s) => {
        const pf = readable(p, f);
        return pf ? resolveSite(p, pf, s) : [];
    };
};

export const PHP_RESOLVER: Resolver = { program };

/** Run for its side effect: the program's `miss` hears of the classes the reads must fetch (`wants.ts`). */
export const resolveAll = (p: Program, f: RulesFile): void => {
    const pf = readable(p, f);
    if (pf) f.sites.forEach((s) => resolveSite(p, pf, s));
};
