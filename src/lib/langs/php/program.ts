/**
 * What an expression holds, from native declarations alone (parameter, property and return types, `new`), and the
 * method a call on it reaches. What the files read can't prove is null and names nothing: a method not declared, or
 * not visible from the call, may be one `__call` takes instead.
 */

import type { RulesFile } from "../../engine/rule-table.ts";
import type { ModuleContext } from "../../engine/pack.ts";
import { cycleScope } from "../../core/memo.ts";
import { child, namedChildren, textOf } from "../../engine/syntax.ts";
import { byRefAt, createCallees, methodByRefAt } from "./callees.ts";
import { createClasses } from "./classes.ts";
import { indexFiles, type PClass, type PFile } from "./files.ts";
import { createMembers, type Found } from "./members.ts";
import { assertedOn, otherTests, passesOf, testsOf, testsWith } from "./narrowing.ts";
import { classNameNode, functionAround, modifiers } from "./nodes.ts";
import { CALLS } from "./rules.ts";
import { after, inLoop, reachOf, VAR_TAG, varsOf } from "./variables.ts";

/** A method a call reaches, with the class its lookup started from. */
type Reached = { r: Found; receiver: PClass };

/** `miss` hears of each file Composer would load that no file read is. */
export const createProgram = (files: readonly RulesFile[], ctx: ModuleContext, miss?: (path: string) => void) => {
    const fx = indexFiles(files);
    const classes = createClasses(fx, ctx, miss);
    const { classAt, classByName, classNamed, scopeOf, selfAt, typeName } = classes;
    const { methodOf, visible, derives, hides, constructorOf, propertyOf } = createMembers(classes, fx.privates);
    const { functionOf, isAssertionApi } = createCallees(fx, classes);

    /** The class a test names: a class name's, or the class of what it is compared with where nothing else may narrow that; null when not known. */
    const testedClass = (pf: PFile, cls: number | "?", from: number): PClass | null => {
        if (cls === "?") return null;
        if (classNameNode(pf.t, cls) >= 0) return classAt(pf, cls);
        return otherTests(pf.t, cls, from).length > 0 || assertedOn(pf.t, cls, fx.asserts) ? null : typeOf(pf, cls);
    };

    // callOf and typeOf read one another across a cycle.
    const { perKey } = cycleScope();
    const callOf: (pf: PFile, call: number) => Reached | null = perKey(null, (pf, call) => {
        const t = pf.t;
        const key = textOf(t, child(t, call, "name")).toLowerCase();
        const s = child(t, call, "scope");
        const object = child(t, call, "object");
        // A `::` scope names a class, self, static or parent; an expression's (`$x::m()`) text is no class name.
        const receiver = s >= 0 ? classAt(pf, s) : typeOf(pf, object);
        if (!receiver) return null;
        const r = methodOf(receiver, key);
        if (!r || !visible(r, scopeOf(pf, call))) return null;
        if (s >= 0) return { r, receiver: t.type[s] === "relative_scope" ? (selfAt(pf, call) ?? receiver) : receiver };
        if (hides(pf, call, receiver, key, r) || assertedOn(t, object, fx.asserts, call)) return null;
        // Where the receiver's class is tested, each class tested must reach the same method, or be the receiver's or above it.
        const narrowed = testsWith(t, object).some(([cls, from]) => {
            const c = testedClass(pf, cls, from);
            return !c || (methodOf(c, key)?.m !== r.m && !derives(receiver, c));
        });
        return narrowed ? null : { r, receiver };
    });

    /** The classes an inline PHPDoc's `@var` tags name, `?Foo`, `Foo|null` and `Foo<…>` as Foo; null for any other type. */
    const docTypes = (pf: PFile, n: number): (PClass | null)[] =>
        [...textOf(pf.t, n).matchAll(VAR_TAG)].map(([, , type]) => {
            const name = type.replace(/^\?|\|null$|^null\||<.*$/gi, "");
            return /^\\?\w+(\\\w+)*$/.test(name) && !/^(self|static|parent)$/i.test(name) ? classNamed(pf, name, n) : null;
        });

    /** An anonymous class's or an expression's text is no class name, so null. */
    const createdAt = (pf: PFile, e: number): PClass | null => classAt(pf, namedChildren(pf.t, e)[0] ?? -1);

    const constructorAt = (pf: PFile, e: number): Found | PClass | null => {
        const c = createdAt(pf, e);
        return c && constructorOf(c, scopeOf(pf, e));
    };

    const typeOf: (pf: PFile, e: number) => PClass | null = perKey(null, (pf, e) => {
        const t = pf.t;
        const ty = t.type[e];
        if (ty === "parenthesized_expression") return typeOf(pf, namedChildren(t, e)[0] ?? -1);
        if (ty === "variable_name") return variableAt(pf, e, textOf(t, e).slice(1));
        if (ty === "object_creation_expression") return createdAt(pf, e);
        // A property or a call's result passed earlier, or what it hangs off (`ensure_item_sub($this)`), to a call that may assert its type unseen is unknown, as a variable is; `$this` itself keeps its class.
        if (passesOf(t, e).some((c) => (t.end[c] <= t.start[e] || inLoop(t, -1, c, e)) && unread(pf, c))) return null;
        if (ty.endsWith("member_access_expression")) {
            const name = child(t, e, "name");
            const c = t.type[name] === "name" ? typeOf(pf, child(t, e, "object")) : null;
            const p = c && propertyOf(c, textOf(t, name), scopeOf(pf, e));
            return p && typeName(p.owner.file, p.m.node, p.host, null);
        }
        if (!CALLS.has(ty)) return null;
        const c = callOf(pf, e);
        if (!c) return null;
        // `static`, the object's class, isn't known where a test may narrow the receiver, or where `Base::m()` passes `$this` on.
        const s = child(t, e, "scope");
        const unsure = s >= 0 ? t.type[s] !== "relative_scope" && !c.r.m.isStatic : testsOf(t, child(t, e, "object")).length > 0;
        return typeName(c.r.owner.file, child(c.r.owner.file.t, c.r.m.node, "return_type"), c.r.host, unsure ? null : c.receiver);
    });

    /** None where code tests the value, as a test narrows what it is assigned to too; an inline `@var` must name the same class. */
    const assignedClass = (pf: PFile, e: number, doc: number | undefined): PClass | null => {
        const c = testsOf(pf.t, e).length > 0 || assertedOn(pf.t, e, fx.asserts) ? null : typeOf(pf, e);
        return doc === undefined || docTypes(pf, doc).every((d) => d === c) ? c : null;
    };

    const parameterClass = (pf: PFile, p: number): PClass | null => (pf.t.type[p] === "variadic_parameter" || child(pf.t, p, "reference_modifier") >= 0 ? null : typeName(pf, child(pf.t, p, "type"), selfAt(pf, p), null));

    const variableAt = (pf: PFile, n: number, name: string): PClass | null => {
        const t = pf.t;
        const fn = functionAround(t, n);
        if (name === "this") return t.type[fn] === "method_declaration" && !modifiers(t, fn).has("static") ? selfAt(pf, fn) : null;
        if (fn < 0) return null;
        const { dynamic, vars } = varsOf(t, fn);
        const v = vars.get(name);
        const arrow = t.type[fn] === "arrow_function";
        if (dynamic || v?.aliased || v?.use === "ref") return null;
        // A call that may take it by reference may change it then, or later through a reference it keeps: reads after it, or in a loop with it, are unknown.
        if (v?.passed.some((a) => (after(t, a, n) || inLoop(t, fn, a, n)) && mayWrite(pf, a))) return null;
        // An arrow function reads what it doesn't bind from the code around it, as it was when the function was made.
        if (!v) return arrow ? variableAt(pf, fn, name) : null;
        const r = reachOf(t, fn, n, v);
        if (r === "start" && v.param >= 0) return parameterClass(pf, v.param);
        if (r === "start") return v.use || arrow ? variableAt(pf, fn, name) : null;
        if (r !== null) return assignedClass(pf, r, v.doc.get(r));
        // One write in the whole function, which the read must come after for a call on it to work.
        const only = v.values.get(v.writes[0]);
        return v.writes.length === 1 && v.param < 0 && !v.use && only !== undefined ? assignedClass(pf, only, v.doc.get(only)) : null;
    };

    const resolves = (pf: PFile, call: number): boolean => {
        const ty = pf.t.type[call];
        if (ty === "object_creation_expression") return !!constructorAt(pf, call);
        if (CALLS.has(ty)) return !!callOf(pf, call);
        return functionOf(pf, call) !== undefined;
    };

    /** A call that may assert a type unseen. */
    const unread = (pf: PFile, call: number): boolean => !resolves(pf, call) && !isAssertionApi(pf, call);

    /** Whether the call a variable is passed to whole may take it by reference; a callee not found (`$f($x)`, one not read) may. */
    const mayWrite = (pf: PFile, n: number): boolean => {
        const t = pf.t;
        const arg = t.parent[n];
        const call = t.parent[t.parent[arg]];
        const ln = child(t, arg, "name");
        const label = ln < 0 ? "" : textOf(t, ln);
        const i = namedChildren(t, t.parent[arg]).indexOf(arg);
        const ty = t.type[call];
        if (ty === "object_creation_expression") {
            const k = constructorAt(pf, call);
            return !k || ("m" in k && byRefAt(k.owner.file, k.m.node, i, label));
        }
        if (CALLS.has(ty)) {
            const c = callOf(pf, call);
            return c ? methodByRefAt(c.r.owner.file, c.r.m.node, i, label) : !isAssertionApi(pf, call);
        }
        const f = functionOf(pf, call);
        if (f === undefined) return !isAssertionApi(pf, call);
        if (typeof f === "number") return f >= 0 && (label !== "" || i === f);
        return f.some((d) => byRefAt(d.pf, d.n, i, label));
    };

    return { pfileOf: (f: RulesFile): PFile | undefined => fx.pfiles.get(f.path), classAt, classByName, scopeOf, callOf, createdAt, constructorOf };
};

export type Program = ReturnType<typeof createProgram>;
