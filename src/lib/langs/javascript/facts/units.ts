/** A function nested in a function body is no unit: it belongs to the outer one. */

import { child, childOfType, hasToken, namedChildren, prevSibling, textOf, tokenOf, type Flat } from "../../../engine/syntax.ts";
import type { Unit, UnitKind } from "../../../engine/pack.ts";
import { assignmentIn, fieldName, isFn, METHODS, objectOf, propName, unwrap } from "./nodes.ts";
import { createUnitList, type AddUnit } from "./unit-list.ts";

/** What an `export` statement holds besides the expression of `export = x`. */
const NOT_EXPORTED = new Set(["export_clause", "namespace_export", "string", "decorator"]);

type Code = "module" | "component";

const qualified = (name: string, parent?: Unit) => (parent ? `${parent.qname}.${name}` : name);

const keyword = (t: Flat, n: number, word: string) => {
    const c = tokenOf(t, n, word);
    return c >= 0 ? c : n;
};

const createMemberUnits = (t: Flat, addUnit: AddUnit) => {
    const classMembers = (cls: number, parent: Unit) => namedChildren(t, child(t, cls, "body")).forEach((m) => classMember(m, parent));
    const classMember = (m: number, parent: Unit) => {
        const ty = t.type[m];
        if (METHODS.has(ty)) method(m, memberStart(m), child(t, m, "name"), parent, m);
        if (ty !== "public_field_definition" && ty !== "field_definition") return;
        const value = unwrap(t, child(t, m, "value"));
        if (isFn(t, value)) method(m, memberStart(m), fieldName(t, m), parent, value);
    };
    /** An object literal's property that is a method or holds a function: its unit; false for any other property. */
    const objectMethod = (p: number, parent: Unit): boolean => {
        if (t.type[p] === "method_definition") {
            method(p, p, child(t, p, "name"), parent, p);
            return true;
        }
        if (t.type[p] !== "pair") return false;
        const value = unwrap(t, child(t, p, "value"));
        if (!isFn(t, value)) return false;
        method(p, p, child(t, p, "key"), parent, value);
        return true;
    };
    const objectMembers = (obj: number, parent: Unit) => namedChildren(t, obj).forEach((p) => objectMethod(p, parent));
    /** A component's own options, whose groups of functions (`methods: {…}`, `computed: {…}`) are units too, each holding its functions. */
    const componentOptions = (obj: number, parent: Unit) => namedChildren(t, obj).forEach((p) => componentOption(p, parent));
    const componentOption = (p: number, parent: Unit) => {
        if (objectMethod(p, parent) || t.type[p] !== "pair") return;
        const value = unwrap(t, child(t, p, "value"));
        if (t.type[value] !== "object") return;
        const key = child(t, p, "key");
        const name = propName(t, key);
        objectMembers(value, addUnit(p, p, key, name, `${parent.qname}.${name}`, "value", parent, value));
    };
    const method = (node: number, outer: number, nameNode: number, parent: Unit, value: number) => {
        const name = propName(t, nameNode);
        addUnit(node, outer, nameNode, name, `${parent.qname}.${name}`, "method", parent, value);
    };
    /** A class member's first decorator: tree-sitter keeps decorators as the member's siblings. */
    const memberStart = (n: number): number => {
        const p = prevSibling(t, n);
        return p >= 0 && t.type[p] === "decorator" ? memberStart(p) : n;
    };

    return { classMembers, objectMembers, componentOptions };
};
type MemberUnits = ReturnType<typeof createMemberUnits>;

const createDeclarationUnits = (t: Flat, addUnit: AddUnit, { classMembers, objectMembers, componentOptions }: MemberUnits, code: Code) => {
    /** A function or class declaration's unit, called `default` when it has no name. */
    const named = (decl: number, outer: number, kind: UnitKind, parent?: Unit): Unit => {
        const nm = child(t, decl, "name");
        const name = nm >= 0 ? textOf(t, nm) : "default";
        return addUnit(decl, outer, nm >= 0 ? nm : outer, name, qualified(name, parent), kind, parent, decl);
    };
    const exportDefault = (s: number, value: number, parent?: Unit) => {
        const e = unwrap(t, value);
        if (t.type[e] === "class") classMembers(e, addUnit(s, s, keyword(t, s, "default"), "default", qualified("default", parent), "class", parent, e));
        else defaultUnit(s, keyword(t, s, "default"), value, parent);
    };
    /** `export default <expr>` and `export = <expr>`: a unit called default, with the methods of an object literal it builds. A name exported this way has its own unit. */
    const defaultUnit = (s: number, nameNode: number, value: number, parent?: Unit) => {
        const e = unwrap(t, value);
        if (t.type[e] === "identifier") return;
        const u = addUnit(s, s, nameNode, "default", "default", isFn(t, e) ? "function" : "value", parent, e);
        const obj = objectOf(t, value);
        if (obj >= 0) (code === "component" ? componentOptions : objectMembers)(obj, u);
    };
    /** Each declared variable: a class, a function, or a value with an object literal's methods. A statement declaring one variable is its unit whole. */
    const variables = (decl: number, outer: number, parent?: Unit) => {
        const declarators = namedChildren(t, decl).filter((c) => t.type[c] === "variable_declarator");
        declarators.forEach((d) => variable(d, declarators.length === 1 ? outer : d, parent));
    };
    const variable = (d: number, node: number, parent?: Unit) => {
        const nm = child(t, d, "name");
        if (t.type[nm] !== "identifier") return;
        const value = child(t, d, "value");
        const init = unwrap(t, value);
        const name = textOf(t, nm);
        const qname = qualified(name, parent);
        if (t.type[init] === "class") return classMembers(init, addUnit(d, node, nm, name, qname, "class", parent, init));
        if (isFn(t, init)) {
            addUnit(d, node, nm, name, qname, "function", parent, init);
            return;
        }
        const obj = code === "component" && t.type[init] !== "object" ? -1 : objectOf(t, value);
        const u = addUnit(d, node, nm, name, qname, "value", parent, obj);
        if (obj >= 0) objectMembers(obj, u);
    };
    /** `a.b = function`, `a.b = class`, and the object literal of `module.exports = {...}`. */
    const assignment = (decl: number, outer: number, parent?: Unit) => {
        const e = assignmentIn(t, decl);
        if (e < 0) return;
        const lhs = child(t, e, "left");
        const right = child(t, e, "right");
        const rhs = unwrap(t, right);
        if (t.type[lhs] !== "member_expression" && t.type[lhs] !== "subscript_expression") return;
        const lhsText = textOf(t, lhs);
        const nameNode = t.type[lhs] === "member_expression" ? child(t, lhs, "property") : child(t, lhs, "index");
        const name = propName(t, nameNode);
        if (isFn(t, rhs)) {
            addUnit(decl, outer, nameNode, name, lhsText, /^(module\.)?exports\./.test(lhsText) ? "function" : "method", parent, rhs);
            return;
        }
        if (t.type[rhs] === "class") return classMembers(rhs, addUnit(decl, outer, nameNode, name, lhsText, "class", parent, rhs));
        const obj = lhsText === "module.exports" ? objectOf(t, right) : -1;
        if (obj >= 0) objectMembers(obj, addUnit(decl, outer, lhs, "module.exports", "module.exports", "value", parent, obj));
    };

    return { named, exportDefault, defaultUnit, variables, assignment };
};

/** In a component's code a variable a call builds (`withDefaults(defineProps(), {...})`) is no object literal's, whatever object the call is given. */
export const unitsOf = (path: string, t: Flat, code: Code): Unit[] => {
    const { units, addUnit } = createUnitList(path, t);
    const members = createMemberUnits(t, addUnit);
    const { classMembers } = members;
    const { named, exportDefault, defaultUnit, variables, assignment } = createDeclarationUnits(t, addUnit, members, code);

    const statements = (container: number, parent?: Unit) => namedChildren(t, container).forEach((s) => statement(s, parent));
    const statement = (s: number, parent?: Unit) => {
        if (t.type[s] !== "export_statement") return ambient(s, s, parent);
        const decl = child(t, s, "declaration");
        if (decl >= 0) return ambient(decl, s, parent);
        const value = child(t, s, "value");
        if (value >= 0) return exportDefault(s, value, parent);
        const e = namedChildren(t, s).find((c) => !NOT_EXPORTED.has(t.type[c]));
        if (e !== undefined && hasToken(t, s, "=")) defaultUnit(s, s, e, parent);
    };
    /** A declaration, `declare` unwrapped once; `declare global { ... }` is a namespace called global, as TypeScript reads it. */
    const ambient = (decl: number, outer: number, parent?: Unit) => {
        if (t.type[decl] !== "ambient_declaration") return declaration(decl, outer, parent);
        const block = childOfType(t, decl, "statement_block");
        if (hasToken(t, decl, "global") && block >= 0) return statements(block, addUnit(decl, outer, keyword(t, decl, "global"), "global", qualified("global", parent), "namespace", parent, decl));
        const inner = namedChildren(t, decl)[0];
        if (inner !== undefined) declaration(inner, outer, parent);
    };
    const declaration = (decl: number, outer: number, parent?: Unit) => {
        switch (t.type[decl]) {
            case "function_declaration":
            case "generator_function_declaration":
            case "function_signature":
                named(decl, outer, "function", parent);
                return;
            case "class_declaration":
            case "abstract_class_declaration":
                return classMembers(decl, named(decl, outer, "class", parent));
            case "interface_declaration":
            case "type_alias_declaration":
            case "enum_declaration": {
                const nm = child(t, decl, "name");
                addUnit(decl, outer, nm, textOf(t, nm), qualified(textOf(t, nm), parent), "type", parent, decl);
                return;
            }
            case "internal_module":
            case "module": {
                const nm = child(t, decl, "name");
                const name = propName(t, nm);
                const u = addUnit(decl, outer, nm, name, qualified(name, parent), "namespace", parent, decl);
                const body = child(t, decl, "body");
                if (body >= 0) statements(body, u);
                return;
            }
            case "lexical_declaration":
            case "variable_declaration":
                return variables(decl, outer, parent);
            case "expression_statement":
                return assignment(decl, outer, parent);
        }
    };

    statements(0);
    return units;
};
