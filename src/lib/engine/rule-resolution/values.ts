/** One mutually recursive core: a name's value may need a type, a type a name, and a member an expression. */

import { scopeAround, scopesOut, type RulesBinding, type RulesFile, type RulesImport, type RulesScope } from "../rule-table.ts";
import { takeWhile } from "../../../vendor/es-toolkit.ts";
import { firstResult } from "../../core/lists.ts";
import { err, ok, type Result } from "../../core/result.ts";
import type { TypeName } from "../rule-resolution.ts";
import type { Unit } from "../pack.ts";
import { textOf } from "../syntax.ts";
import type { Files } from "./files.ts";
import type { TypeMembers } from "./members.ts";
import { agreed, classUnit, MAX_DEPTH, NONE, unitOfAll, type Val } from "./model.ts";
import type { Modules } from "./modules.ts";
import { moduleNameKey, seenAt } from "./scopes.ts";

const SELF_VALS = { self: "instance", selfclass: "class", super: "super" } as const;

/** Reasons a star import's module leaves a name unsure, as though that module weren't read. */
const UNSURE_STARS = new Set(["star import", "star import not read", "star ambiguous"]);

/** The answers so far, or why the name can't be known. */
type Finds = Result<Val[], Val>;

/** An inline module that binds no name sees its parent only through `use super::*`, and nothing else's glob: null where the lookup goes on to the parent. */
const inlineModule = (stars: readonly RulesImport[]): Val | null => {
    if (stars.length === 1 && stars[0].spec === "super") return null;
    return NONE(stars.length > 0 ? "glob import in inline module" : "inline module");
};

export type Values = ReturnType<typeof createValues>;

export const createValues = ({ typing, fileOf, bindingOfUnit, starsIn, packageOf, keyOfTypeUnit, selfUnit }: Files, { moduleOf, ownNamed, implicitImport, packageLookup }: Modules, members: TypeMembers) => {
    /**
     * A class body's annotation read once the body ran (deferred) sees all the body binds; where the Python version
     * decides that, a binding below it makes the name unknown.
     */
    const nameVal = (f: RulesFile, scope: RulesScope, name: string, node: number, at: number, depth: number): Val => {
        const deferred = scope.kind === "class" ? typing.deferredAnnotation?.(f.flat, node) : null;
        const later = deferred && scope.names.get(name)?.some((b) => b.from !== undefined && b.from > at);
        if (later && deferred === "unknown") return NONE("an annotation the Python version reads");
        return lookup(f, scope, name, depth, later ? Number.MAX_SAFE_INTEGER : at);
    };

    const lookup = (f: RulesFile, scope: RulesScope, name: string, depth: number, at: number): Val =>
        firstResult(scopesOut(scope), (s) => inScope(f, scope, name, depth, at, s)) ?? unboundVal(f, name, depth);

    /** Null where the lookup goes on outward. */
    const inScope = (f: RulesFile, scope: RulesScope, name: string, depth: number, at: number, s: RulesScope): Val | null => {
        const bs = seenAt(s.names.get(name), at);
        // A class body is seen only by the code right in it, but its type parameters are seen inside it.
        if (s.kind === "class" && s !== scope) return bs?.some((b) => b.kind === "param") ? NONE("type parameter") : null;
        if ((!bs || bs.length === 0) && s.kind === "module" && s !== f.module) return inlineModule(starsIn(s));
        if (!bs || bs.length === 0) return null;
        if (s.kind === "module") return bindingsVal(f, bs, depth);
        if (bs.some((b) => b.kind === "global")) return topLevel(f, name, depth);
        if (bs.every((b) => b.kind === "nonlocal")) return null;
        return localsVal(f, bs, depth);
    };

    const localsVal = (f: RulesFile, bs: RulesBinding[], depth: number): Val => {
        if (bs.length === 1) return boundOnceVal(f, bs[0], depth);
        if (!bs.every((b) => b.kind === "local" && (b.typeNode >= 0 || b.init >= 0))) return NONE("local");
        const vs = bs.map((b) => localVal(f, b, depth + 1));
        const keys = new Set(vs.map((v) => (v.kind === "instance" ? v.key : "")));
        return keys.size === 1 && !keys.has("") ? vs[0] : NONE("local");
    };

    const boundOnceVal = (f: RulesFile, b: RulesBinding, depth: number): Val => {
        if (b.unit) return { kind: "unit", unit: b.unit };
        return b.import ? importVal(f, b.import, depth + 1) : localVal(f, b, depth + 1);
    };

    const unboundVal = (f: RulesFile, name: string, depth: number): Val => {
        if (typing.builtins?.has(name)) return NONE("builtin");
        const implicit = implicitImport(f, name);
        if (implicit) return implicit;
        if (starsIn(f.module).length > 0) return packageOf(f) ? NONE("star import") : throughStars(f, name, depth + 1);
        return packageLookup(f, name) ?? NONE(`unbound ${name}`);
    };

    const localVal = (f: RulesFile, b: RulesBinding, depth: number): Val => {
        if (depth > MAX_DEPTH) return NONE("too deep");
        if (b.kind === "self" || b.kind === "selfclass") return selfVal(f, b.node, b.kind, depth + 1);
        if (b.typeNode >= 0) {
            // Read where the type is written: a Python parameter's annotation outside its function, as it runs.
            const key = typeKey(f, b.typeNode, scopeAround(f, b.typeNode), depth + 1);
            return key ? { kind: "instance", key } : NONE("type not resolved");
        }
        if (b.init >= 0) {
            const v = b.initResult !== undefined ? callResult(f, b.init, b.scope, b.initResult, depth + 1) : exprVal(f, b.init, b.scope, depth + 1);
            return v.kind === "instance" || v.kind === "class" || v.kind === "module" ? v : NONE("initializer");
        }
        return NONE("local");
    };

    const exprVal = (f: RulesFile, e: number, scope: RulesScope, depth: number): Val => {
        if (depth > MAX_DEPTH || e < 0) return NONE("too deep");
        const h = typing.hint(f.flat, e);
        if (!h) return NONE("no hint");
        switch (h.kind) {
            case "self":
            case "selfclass":
            case "super":
                return selfVal(f, e, h.kind, depth + 1);
            case "name":
                return nameExprVal(f, h.node, depth);
            case "member": {
                const v = memberVal(exprVal(f, h.object, scope, depth + 1), h.name, depth + 1);
                if (v.kind !== "unit") return v;
                const g = fileOf(v.unit);
                return typing.property?.(g.flat, v.unit.node) ? resultOf(v.unit, undefined, depth) : v;
            }
            case "path":
                return memberVal(exprVal(f, h.qualifier, scope, depth + 1), h.name, depth + 1);
            case "new": {
                const key = typeKey(f, h.type, scopeAround(f, h.type), depth + 1);
                return key ? { kind: "instance", key } : NONE("new of unknown type");
            }
            case "call": {
                const callee = exprVal(f, h.callee, scope, depth + 1);
                if (callee.kind === "class") return { kind: "instance", key: callee.key };
                const cls = classUnit(callee);
                if (cls) return { kind: "instance", key: keyOfTypeUnit(cls) };
                return callee.kind === "unit" ? resultOf(callee.unit, undefined, depth) : NONE("callee unknown");
            }
        }
    };

    const nameExprVal = (f: RulesFile, node: number, depth: number): Val => {
        const v = lookup(f, scopeAround(f, node), textOf(f.flat, node), depth + 1, f.flat.start[node]);
        const cls = classUnit(v);
        if (cls) return { kind: "class", key: keyOfTypeUnit(cls) };
        // A type this module implements but doesn't declare: `T::f()` beside `impl T`.
        const implemented = v.kind === "none" && typing.unreadTypes === "module" ? moduleNameKey(f, scopeAround(f, node), textOf(f.flat, node)) : null;
        if (members.declares(implemented)) return { kind: "class", key: implemented };
        if (v.kind === "unit" && v.unit.kind === "value") {
            const vb = bindingOfUnit.get(v.unit.id);
            return vb ? localVal(vb.f, vb.b, depth + 1) : NONE("value");
        }
        return v;
    };

    const memberVal = (obj: Val, name: string, depth: number): Val => {
        switch (obj.kind) {
            case "module": {
                const vs = obj.files.map((g) => topLevel(g, name, depth + 1)).filter((v) => v.kind !== "none");
                const answer = agreed(vs);
                if (answer) return answer;
                const sub = vs.length === 0 ? moduleOf(obj.files[0], `${obj.spec}.${name}`, 0) : [];
                return sub.length > 0 ? { kind: "module", files: sub, spec: `${obj.spec}.${name}` } : NONE("module member");
            }
            case "super":
                // `super()` reads the class attributes after the class's own.
                return members.memberOf(obj.key, name, depth + 1, 1);
            case "class":
                return members.memberOf(obj.key, name, depth + 1);
            case "instance": {
                const m = members.memberOf(obj.key, name, depth + 1);
                if (m.kind === "unit") return members.setOnSelf(obj.key, name) ? NONE("attribute set on self") : m;
                const fv = members.fieldVal(obj.key, name, depth + 1);
                return fv.kind !== "none" ? fv : m;
            }
            case "unit": {
                const cls = classUnit(obj);
                return cls ? memberVal({ kind: "class", key: keyOfTypeUnit(cls) }, name, depth) : NONE("receiver unknown");
            }
            case "none":
                return NONE("receiver unknown");
        }
    };

    const resultOf = (u: Unit, index: number | undefined, depth: number): Val => {
        const g = fileOf(u);
        const rt = typing.returnType(g.flat, u.node, index);
        if (rt < 0) return NONE("no result type");
        const key = typeKey(g, rt, scopeAround(g, rt), depth + 1);
        return key ? { kind: "instance", key } : NONE("result type unknown");
    };

    const callResult = (f: RulesFile, e: number, scope: RulesScope, index: number, depth: number): Val => {
        const h = typing.hint(f.flat, e);
        if (!h || h.kind !== "call") return NONE("not a call");
        const callee = exprVal(f, h.callee, scope, depth + 1);
        return callee.kind === "unit" ? resultOf(callee.unit, index, depth) : NONE("callee unknown");
    };

    const importVal = (f: RulesFile, imp: RulesImport, depth: number): Val => {
        if (depth > MAX_DEPTH) return NONE("import chain too deep");
        if (imp.unproven) return NONE("sys.path may have moved");
        const mods = moduleOf(f, imp.spec, imp.level);
        // A name guessed from the path binds only where the module calls itself so.
        if (imp.implicit && !ownNamed(mods, imp.local)) return NONE("the module's own name differs");
        const { name, spec } = imp;
        if (name === null) return mods.length > 0 ? { kind: "module", files: mods, spec } : NONE(`module ${spec} not read`);
        if (name === "*") return NONE("star");
        const found = mods.map((m) => topLevel(m, name, depth)).filter((v) => v.kind !== "none");
        const sub = moduleOf(f, spec ? `${spec}.${name}` : name, imp.level).filter((g) => !mods.includes(g));
        const answer = sub.length === 0 ? agreed(found) : null;
        if (answer) return answer;
        if (found.length === 0 && sub.length > 0) return { kind: "module", files: sub, spec: `${spec}.${name}` };
        return NONE(found.length + sub.length === 0 ? `import ${spec}:${name} not read` : "import ambiguous");
    };

    const topLevel = (f: RulesFile, name: string, depth: number): Val => {
        const bs = (f.module.names.get(name) ?? []).filter((b) => b.kind !== "global" && b.kind !== "nonlocal");
        if (bs.length > 0) return bindingsVal(f, bs, depth);
        if (starsIn(f.module).length > 0) return throughStars(f, name, depth + 1);
        return packageLookup(f, name) ?? NONE(`no ${name} in ${f.path}`);
    };

    const bindingsVal = (f: RulesFile, bs: RulesBinding[], depth: number): Val => {
        // A star import after the binding, in its scope, may replace it.
        const lastStar = Math.max(-1, ...starsIn(bs[0].scope).map((i) => f.flat.start[i.stmt]));
        if (bs.some((b) => f.flat.start[b.node] < lastStar)) return NONE("star import after it");
        // `import a` and `import a.b` both bind the package a.
        const unit = unitOfAll(bs);
        if (unit) return { kind: "unit", unit };
        const first = bs[0].import;
        if (first?.name === null && bs.every((b) => b.import?.name === null && b.import.spec === first.spec && b.import.level === first.level)) return importVal(f, first, depth + 1);
        return bs.length === 1 ? boundOnceVal(f, bs[0], depth) : NONE("bound more than once");
    };

    /** Known only when every star module is read and exactly one declares the name. */
    const throughStars = (f: RulesFile, name: string, depth: number): Val => {
        if (depth > MAX_DEPTH) return NONE("too deep");
        const found = starsIn(f.module).reduce<Finds>(starFinds(f, name, depth), ok([]));
        if (!found.ok) return found.error;
        return agreed(found.value) ?? NONE(found.value.length > 1 ? "star ambiguous" : `no ${name} in ${f.path}`);
    };

    /** Once the name can't be known, nothing more is asked. */
    const starFinds =
        (f: RulesFile, name: string, depth: number) =>
        (found: Finds, i: RulesImport): Finds => {
            if (!found.ok) return found;
            if (i.unproven) return err(NONE("sys.path may have moved"));
            const mods = moduleOf(f, i.spec, i.level);
            if (mods.length === 0) return err(NONE("star import not read"));
            return mods.reduce<Finds>(moduleFinds(name, depth), found);
        };

    const moduleFinds =
        (name: string, depth: number) =>
        (found: Finds, m: RulesFile): Finds => {
            if (!found.ok) return found;
            const takes = typing.starNames?.(m);
            if (takes === "unknown") return err(NONE("star import's __all__ not literal"));
            if (takes && !takes(name)) return found;
            const v = topLevel(m, name, depth + 1);
            if (v.kind === "none" && UNSURE_STARS.has(v.why)) return err(NONE("star import not read"));
            return v.kind === "none" ? found : ok([...found.value, v]);
        };

    const typeKey = (f: RulesFile, typeNode: number, scope: RulesScope, depth: number): string | null => {
        if (depth > MAX_DEPTH) return null;
        const tn = typing.typeName(f.flat, typeNode);
        if (!tn) return null;
        if (tn.kind === "self") {
            const cls = selfUnit(f, typeNode);
            return cls ? selfKey(f, cls, depth + 1) : null;
        }
        if (typing.packages) return packageTypeKey(f, tn, scope, depth);
        const v = tn.kind === "name" ? nameVal(f, scope, textOf(f.flat, tn.node), tn.node, f.flat.start[tn.node], depth + 1) : memberVal(exprVal(f, tn.qualifier, scope, depth + 1), tn.name, depth + 1);
        if (v.kind === "class") return v.key;
        const cls = classUnit(v);
        if (cls) return keyOfTypeUnit(cls);
        if (tn.kind === "name" && typing.unreadTypes === "module" && v.kind === "none") return moduleNameKey(f, scope, textOf(f.flat, tn.node));
        return null;
    };

    /** Go: a type is its package and its name, unless a function declares its own. */
    const packageTypeKey = (f: RulesFile, tn: Exclude<TypeName, { kind: "self" }>, scope: RulesScope, depth: number): string | null => {
        if (tn.kind === "name") return packageNameKey(f, textOf(f.flat, tn.node), scope);
        const q = exprVal(f, tn.qualifier, scope, depth + 1);
        if (q.kind !== "module") return null;
        const pk = q.files.map((g) => packageOf(g)).find((k) => k);
        return pk ? `${pk}#${tn.name}` : null;
    };

    const packageNameKey = (f: RulesFile, name: string, scope: RulesScope): string | null => {
        if (takeWhile(scopesOut(scope), (s) => s !== f.module).some((s) => s.names.has(name))) return null;
        const pk = packageOf(f);
        return pk ? `${pk}#${name}` : null;
    };

    /** Inside an impl, `self` is the type it implements; else the class. The depth goes on: an impl's type may name `Self`. */
    const selfKey = (f: RulesFile, cls: Unit, depth: number): string => {
        const owner = typing.ownerType?.(f.flat, cls.node) ?? -1;
        if (owner >= 0) return typeKey(f, owner, scopeAround(f, cls.node), depth + 1) ?? `?${cls.id}`;
        return keyOfTypeUnit(cls);
    };

    const selfVal = (f: RulesFile, n: number, kind: keyof typeof SELF_VALS, depth: number): Val => {
        const cls = selfUnit(f, n);
        return cls ? { kind: SELF_VALS[kind], key: selfKey(f, cls, depth + 1) } : NONE("self outside a class");
    };

    return { nameVal, exprVal, memberVal, importVal, typeKey };
};
