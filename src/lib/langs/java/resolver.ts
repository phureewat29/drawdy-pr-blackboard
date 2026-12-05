// The JLS's name rules (chapters 4, 6, 8 and 15.12), where the files read prove them for code that compiles: what they can't prove names nothing, and so does a site in code with a parse gap.

import type { RulesSite } from "../../engine/rule-table.ts";
import { isNotNil, uniq } from "../../../vendor/es-toolkit.ts";
import { hasToken, namedChildren } from "../../engine/syntax.ts";
import { named, type Named, type Resolver } from "../../engine/pack.ts";
import { importable } from "./access.ts";
import { ctorOf, pick } from "./calls.ts";
import { argsOf, callOf, exprVal, nameVal, receiverOf, selfOf, superVal, typeOf } from "./expressions.ts";
import { isIface, memberTypesOf, readFiles, type JFile, type JType } from "./files.ts";
import { unsureAt } from "./gaps.ts";
import { jdkPackage } from "./library.ts";
import { membersOf, methodsOf } from "./members.ts";
import { accessOf, anonymousBody, creationOf, dotted, isType, mayBeType, namesOf, qualifiedCreation, typeParts } from "./nodes.ts";
import { classAround } from "./scopes.ts";
import { fqnType, resolveParts, superclassOf, typeName } from "./type-names.ts";

/** `import static a.b.C.m;` names every static member m that C declares and the file may use: each overload of m, and a member type m. */
const importSite = (jf: JFile, s: RulesSite): Named => {
    const i = jf.f.imports.find((x) => x.node === s.node);
    if (!i) return [];
    if (jf.singles.includes(i)) {
        const r = fqnType(jf, [...namesOf(i.spec), s.name], true);
        return r.k === "type" ? named(r.t.unit, s.ref) : [];
    }
    const c = fqnType(jf, namesOf(i.spec), true);
    if (c.k !== "type") return [];
    const methods = membersOf(c.t).methods.get(s.name) ?? [];
    const type = memberTypesOf(c.t).get(s.name);
    const units = [...methods.filter((m) => m.isStatic && importable(jf, m)).map((m) => m.unit), ...(type && importable(jf, { access: accessOf(type.file.t, type.node, isIface(c.t)), owner: c.t }) ? [type.unit] : [])];
    const known = uniq(units.filter(isNotNil));
    return known.length > 0 ? [{ ref: s.ref, units: known }] : [];
};

const constructorCall = (jf: JFile, n: number): Named => {
    const t = jf.t;
    const call = t.parent[n];
    const c = classAround(jf, n);
    const target = c && t.type[n] === "super" ? superclassOf(c) : c;
    return target && target.k !== "lib" ? ctorOf(jf, n, target, t.type[n] === "super" ? "super" : "this", { node: call, args: argsOf(jf, call) }) : [];
};

/** `x::m` names the one method m of x's type it may reach; `Foo::new` names the type, and the constructor when it has one. */
const methodReference = (jf: JFile, s: RulesSite): Named => {
    const t = jf.t;
    const n = s.node;
    const ref = t.parent[n];
    const parts = namedChildren(t, ref);
    if (parts.length > 1 && n === parts[parts.length - 1]) {
        const q = t.type[parts[0]] === "super" ? superVal(jf, parts[0]) : exprVal(jf, parts[0]);
        const T = typeOf(q);
        const self = selfOf(jf, parts[0]);
        return T ? named(pick(jf, n, T, methodsOf(T, s.name), null, receiverOf(q, self, T), argsOf(jf, ref))?.unit, s.ref) : [];
    }
    const q = exprVal(jf, n);
    if (q.k !== "type" || q.res.k !== "type") return [];
    return [...named(q.res.t.unit, s.ref), ...(hasToken(t, ref, "new") ? ctorOf(jf, n, q.res.t, "ref", null).map((x) => ({ ...x, ref: s.ref })) : [])];
};

const typeAt = (jf: JFile, s: RulesSite): JType | null => {
    const t = jf.t;
    const n = s.node;
    const p = t.parent[n];
    if (t.type[n] === "type_identifier") {
        const r = resolveParts(jf, n, typeParts(t, s.shape === "path" ? p : n));
        return r.k === "type" ? r.t : null;
    }
    if (s.shape === "path") {
        const r = resolveParts(jf, n, dotted(t, p));
        return r.k === "type" ? r.t : null;
    }
    if (!mayBeType(t, n)) return null;
    // A name before `.` names a type only when no variable has it: `state.read()` names the field state.
    const q = isType(t, n) ? ({ k: "type", res: typeName(jf, n, s.name) } as const) : nameVal(jf, n, s.name);
    return q.k === "type" && q.res.k === "type" ? q.res.t : null;
};

const resolveSite = (jf: JFile, s: RulesSite): Named => {
    const t = jf.t;
    const n = s.node;
    // A file of a JDK package (a stub) is no part of a build that has the JDK's.
    if (unsureAt(t, n) || jdkPackage(jf.pkg)) return [];
    if (s.ref === "import") return importSite(jf, s);
    if (t.type[n] === "this" || t.type[n] === "super") return constructorCall(jf, n);
    const p = t.parent[n];
    const pt = t.type[p];
    if (pt === "method_invocation" && t.field[n] === "name") return named(callOf(jf, n)?.unit, s.ref);
    if (pt === "method_reference") return methodReference(jf, s);
    // `Outer.Inner` in an expression: a member type, where no field has the name.
    if (pt === "field_access" && t.field[n] === "field") {
        const v = exprVal(jf, p);
        return v.k === "type" && v.res.k === "type" ? named(v.res.t.unit, s.ref) : [];
    }
    const creation = creationOf(t, n);
    if (creation >= 0 && qualifiedCreation(t, creation)) return [];
    const T = typeAt(jf, s);
    if (!T) return [];
    if (creation < 0) return named(T.unit, s.ref);
    // `new Foo(…)`, an anonymous `new Foo(…) { … }` too: the type, and the constructor of Foo the arguments reach.
    return [...named(T.unit, "type"), ...ctorOf(jf, n, T, anonymousBody(t, creation) !== undefined ? "anonymous" : "new", { node: creation, args: argsOf(jf, creation) })];
};

const program: Resolver["program"] = (files, ctx) => {
    const jfileOf = readFiles(files, ctx);
    // A site reaches only a unit of its own name; `this(…)` and `super(…)` a constructor, a record component's name the record's implicit accessor.
    const names = new Set([
        "this",
        "super",
        ...files.flatMap((f) => [
            ...f.units.map((u) => u.name),
            ...[...jfileOf(f).byNode.values()].filter((T) => T.kind === "record").flatMap((T) => [...membersOf(T).fields.keys()]),
        ]),
    ]);
    return (f, s) => (names.has(s.name) ? resolveSite(jfileOf(f), s) : []);
};

export const JAVA_RESOLVER: Resolver = { program };
