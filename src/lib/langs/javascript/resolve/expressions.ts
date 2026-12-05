import { memoize } from "../../../../vendor/es-toolkit.ts";
import { lookup } from "../../../core/maps.ts";
import type { CycleScope } from "../../../core/memo.ts";
import { child, namedChildren, textOf, tokensOf } from "../../../engine/syntax.ts";
import { scopeAt, type FileFacts } from "../facts/file-facts.ts";
import { requireSpec } from "../facts/modules.ts";
import { assertedType, propName } from "../facts/nodes.ts";
import { bindingOf, NS, VALUE } from "../facts/bindings.ts";
import type { Context } from "./context.ts";
import { asSide, external, merge, namespace, NONE, perNode, unknown, type Side, type Val } from "./values.ts";

/** Calls that return their first argument. */
const RETURNS_FIRST = /^(Object\.)?(freeze|seal|assign)$|^Object(Freeze|Seal|Assign)$/;

export const createExpressions = ({ resolveModule, bindingVal, moduleVal, receiverVal, thisVal, typeVal, memberOf }: Context, memos: CycleScope) => {
    const evalExpr = perNode(memos, "no expression", (f, n) => evaluate(f, n));

    const identifierVal = (f: FileFacts, n: number): Val => {
        const name = textOf(f.flat, n);
        const b = bindingOf(scopeAt(f, n), name, VALUE | NS);
        if (b) return bindingVal(f, b);
        return name === "exports" ? moduleVal(f.path) : unknown(`global ${name}`);
    };

    const innerVal = (f: FileFacts, n: number): Val => evalExpr(f, namedChildren(f.flat, n)[0] ?? -1);

    // `x as T` names what x names, with T's members when the read files declare T. A type outside them (`any`, a
    // package's) leaves x's own members, the code that runs; one they can't resolve leaves the members unknown.
    const assertionVal = (f: FileFacts, n: number): Val => {
        const t = f.flat;
        const type = assertedType(t, n);
        const inner = evalExpr(f, namedChildren(t, n).find((c) => t.type[c] !== "type_arguments") ?? -1);
        if (type < 0) return inner;
        const asserted = typeVal(f, type);
        if (asserted.shapes.length > 0 || asserted.union || asserted.assigned || asserted.module) return { ...asserted, units: inner.units };
        return asserted.unknown && t.type[type] !== "predefined_type" ? { units: inner.units, shapes: [], unknown: asserted.unknown } : inner;
    };

    const subscriptVal = (f: FileFacts, n: number): Val => {
        const t = f.flat;
        const idx = child(t, n, "index");
        if (t.type[idx] !== "string") return unknown("computed member");
        return memberOf(receiverVal(f, child(t, n, "object")), propName(t, idx)).next;
    };

    const assignmentVal = (f: FileFacts, n: number): Val => {
        const t = f.flat;
        const lhs = child(t, n, "left");
        if (t.type[lhs] === "member_expression" && propName(t, child(t, lhs, "property")) === "prototype") return evalExpr(f, lhs);
        return evalExpr(f, child(t, n, "right"));
    };

    const logicalVal = (f: FileFacts, n: number): Val => {
        const t = f.flat;
        if (!tokensOf(t, n).some((x) => x === "||" || x === "??" || x === "&&")) return NONE;
        return merge(evalExpr(f, child(t, n, "left")), evalExpr(f, child(t, n, "right")));
    };

    const memberExpression = (f: FileFacts, n: number): Val => {
        const t = f.flat;
        const obj = child(t, n, "object");
        const name = propName(t, child(t, n, "property"));
        if (t.type[obj] === "identifier" && textOf(t, obj) === "module" && !bindingOf(scopeAt(f, n), "module", VALUE) && name === "exports") return moduleVal(f.path);
        if (name === "prototype") return asSide(evalExpr(f, obj), "instance");
        return memberOf(receiverVal(f, obj), name).next;
    };

    const newExpression = (f: FileFacts, n: number): Val => {
        const t = f.flat;
        const ctor = child(t, n, "constructor");
        // A global constructor (Map, Error, URL...) never builds one of the read files' classes.
        if (t.type[ctor] === "identifier" && !bindingOf(scopeAt(f, n), textOf(t, ctor), VALUE)) return external(`new ${textOf(t, ctor)}`);
        const c = evalExpr(f, ctor);
        if (c.external) return external(c.external);
        if (c.unknown) return unknown(`new on ${c.unknown}`);
        return asSide(c, "instance");
    };

    const callExpression = (f: FileFacts, n: number): Val => {
        const t = f.flat;
        const spec = requireSpec(t, n, scopeAt(f, n));
        if (spec !== null) {
            const target = resolveModule(f.path, spec);
            return target.path ? moduleVal(target.path) : unknown(`external module '${spec}'`);
        }
        const fn = child(t, n, "function");
        const args = namedChildren(t, child(t, n, "arguments"));
        const name = fn >= 0 ? textOf(t, fn) : "";
        if (!RETURNS_FIRST.test(name) || args.length === 0) return unknown("call result");
        // `Object.assign(target, …sources)` is the target, naming what it names, with the sources' members over its own.
        const target = evalExpr(f, args[0]);
        if (!/assign$/i.test(name)) return target;
        return { units: target.units, shapes: [], assigned: [target, ...args.slice(1).map((a) => (t.type[a] === "spread_element" ? unknown("a spread source") : evalExpr(f, a)))] };
    };

    /** `await import('m')`: m's namespace. */
    const awaitExpression = (f: FileFacts, n: number): Val => {
        const t = f.flat;
        const inner = namedChildren(t, n)[0];
        if (inner === undefined || t.type[inner] !== "call_expression" || t.type[child(t, inner, "function")] !== "import") return unknown("awaited value");
        const first = namedChildren(t, child(t, inner, "arguments"))[0];
        const spec = first !== undefined && t.type[first] === "string" ? propName(t, first) : null;
        const target = spec ? resolveModule(f.path, spec).path : undefined;
        return target ? namespace(target) : unknown("awaited value");
    };

    const literalVal = (f: FileFacts, n: number, side: Side): Val => {
        const u = unitsByValue(f).get(n);
        const s = f.shapes.get(n);
        return { units: u ? [u] : [], shapes: s ? [{ shape: s, side, file: f }] : [] };
    };
    const unitsByValue = memoize((f: FileFacts) => new Map(f.units.filter((u) => u.valueNode >= 0).map((u) => [u.valueNode, u])), { cache: new WeakMap() });

    const none = (): Val => NONE;
    const instanceLiteral = (f: FileFacts, n: number): Val => literalVal(f, n, "instance");
    const staticLiteral = (f: FileFacts, n: number): Val => literalVal(f, n, "static");

    /** What each kind of expression names. Made once per program: the handlers read its caches. */
    const EXPRESSIONS = lookup<(f: FileFacts, n: number) => Val>({
        identifier: identifierVal,
        shorthand_property_identifier: identifierVal,
        this: thisVal,
        parenthesized_expression: innerVal,
        satisfies_expression: innerVal,
        non_null_expression: innerVal,
        as_expression: assertionVal,
        type_assertion: assertionVal,
        member_expression: memberExpression,
        subscript_expression: subscriptVal,
        new_expression: newExpression,
        call_expression: callExpression,
        await_expression: awaitExpression,
        assignment_expression: assignmentVal,
        ternary_expression: (f, n) => merge(evalExpr(f, child(f.flat, n, "consequence")), evalExpr(f, child(f.flat, n, "alternative"))),
        binary_expression: logicalVal,
        object: instanceLiteral,
        class: staticLiteral,
        function_expression: staticLiteral,
        function: staticLiteral,
        arrow_function: staticLiteral,
        generator_function: staticLiteral,
        string: none,
        template_string: none,
        number: none,
        true: none,
        false: none,
        null: none,
        undefined: none,
        regex: none,
        array: none,
        unary_expression: none,
        update_expression: none,
    });
    const evaluate = (f: FileFacts, n: number): Val => EXPRESSIONS(f.flat.type[n])?.(f, n) ?? unknown(`expression ${f.flat.type[n]}`);

    return { evalExpr };
};
