import { lookup } from "../../../core/maps.ts";
import { child, childOfType, hasToken, namedChildren, nodesWhere, textOf, tokensOf, type Flat } from "../../../engine/syntax.ts";
import type { Unit } from "../../../engine/pack.ts";
import type { FileFacts, Member, Shape } from "./file-facts.ts";
import { assignmentsOf, protoAliasesOf, type UnitOf } from "./assignments.ts";
import { annotatedType, fieldName, METHODS, propName, unwrap } from "./nodes.ts";

type ShapeFacts = Pick<FileFacts, "shapes" | "protoAliases" | "assignments">;

/** Where `this` is something else, so a walk for `this.x = v` stops. */
const CLASS_BOUNDS = new Set(["function_expression", "function_declaration", "generator_function", "generator_function_declaration", "class", "class_declaration", "function"]);
/** In a constructor function an object literal's method is a bound too. */
const FUNCTION_BOUNDS = new Set([...CLASS_BOUNDS, "method_definition"]);
const CONDITIONAL = new Set(["if_statement", "else_clause", "ternary_expression", "switch_case", "switch_default", "catch_clause", "for_statement", "for_in_statement", "while_statement", "do_statement"]);

const accessor = (t: Flat, n: number) => (["get", "set"] as const).find((k) => hasToken(t, n, k));

const typeMembers = (t: Flat, body: number): Pick<Shape, "members" | "open"> => {
    const parts = namedChildren(t, body);
    return {
        members: parts
            .filter((m) => t.type[m] === "property_signature" || t.type[m] === "method_signature")
            .map((m): Member => ({ name: propName(t, child(t, m, "name")), static: false, kind: t.type[m] === "method_signature" ? "signature" : "field", value: -1, typeNode: annotatedType(t, m) })),
        open: parts.some((m) => t.type[m] === "index_signature"),
    };
};

/** `this.x = v` under a root, not past a node in `bounds`, children last to first. In a static method `this` is the class; under a branch the member is only sometimes set. */
const thisAssignments = (t: Flat, root: number, bounds: ReadonlySet<string>): Member[] => {
    const members: Member[] = [];
    const stack = [root];
    // hot path: a walk over every class's and constructor's body on its own stack: a recursive walk in the same order measured 58% slower, and goes as deep as the tree.
    for (let n = stack.pop(); n !== undefined; n = stack.pop()) {
        if (n !== root && bounds.has(t.type[n])) continue;
        // hot path: n's children, a linked list, onto the stack.
        for (let c = t.first[n]; c >= 0; c = t.next[c]) stack.push(c);
        const lhs = t.type[n] === "assignment_expression" ? child(t, n, "left") : -1;
        if (t.type[lhs] !== "member_expression" || t.type[child(t, lhs, "object")] !== "this") continue;
        const { isStatic, conditional } = placement(t, t.parent[n], root);
        members.push({ name: propName(t, child(t, lhs, "property")), static: isStatic, kind: "this", value: child(t, n, "right"), typeNode: -1, ...(conditional ? { conditional } : {}) });
    }
    return members;
};

/** Walking up from `a` to the root: whether a static method holds it, and whether a branch below that method does. */
const placement = (t: Flat, a: number, root: number, conditional = false): { isStatic: boolean; conditional: boolean } => {
    if (a < 0 || a === root) return { isStatic: false, conditional };
    const at = t.type[a];
    if (at === "method_definition") return { isStatic: hasToken(t, a, "static"), conditional };
    const branch = CONDITIONAL.has(at) || (at === "binary_expression" && /^(&&|\|\||\?\?)$/.test(tokensOf(t, a)[0] ?? ""));
    return placement(t, t.parent[a], root, conditional || branch);
};

const shapeNamed = (name: string, kind: Shape["kind"], parts: Partial<Pick<Shape, "members" | "heritage" | "open">> = {}): Shape => ({ name, kind, members: [], heritage: [], open: false, ...parts });

const createShapeReader = (t: Flat, unitOf: UnitOf) => {
    const classMember = (m: number): Member[] => {
        const mt = t.type[m];
        const isStatic = hasToken(t, m, "static");
        if (mt === "public_field_definition" || mt === "field_definition") {
            const v = child(t, m, "value");
            return [{ name: propName(t, fieldName(t, m)), static: isStatic, kind: "field", unit: unitOf(m, unwrap(t, v)), value: v, typeNode: annotatedType(t, m), decl: m }];
        }
        if (!METHODS.has(mt)) return [];
        const name = propName(t, child(t, m, "name"));
        const member: Member = { name, static: isStatic, kind: accessor(t, m) ?? (mt === "method_definition" ? "method" : "signature"), unit: unitOf(m, m), value: m, typeNode: -1 };
        return name === "constructor" && mt === "method_definition" ? [member, ...parameterProperties(m)] : [member];
    };
    /** A constructor's `private x: T` and `readonly x: T` parameters: members of the instance. */
    const parameterProperties = (ctor: number): Member[] =>
        namedChildren(t, child(t, ctor, "parameters"))
            .filter((p) => (t.type[p] === "required_parameter" || t.type[p] === "optional_parameter") && (childOfType(t, p, "accessibility_modifier") >= 0 || hasToken(t, p, "readonly")))
            .filter((p) => t.type[child(t, p, "pattern")] === "identifier")
            .map((p) => ({ name: textOf(t, child(t, p, "pattern")), static: false, kind: "param", value: -1, typeNode: annotatedType(t, p) }));
    const classShape = (n: number): Shape => {
        const nm = child(t, n, "name");
        const heritage = namedChildren(t, childOfType(t, n, "class_heritage"))
            .filter((h) => t.type[h] !== "implements_clause")
            .map((h) => (t.type[h] === "extends_clause" ? child(t, h, "value") : h))
            .filter((base) => base >= 0);
        const body = child(t, n, "body");
        const members = body >= 0 ? [...namedChildren(t, body).flatMap(classMember), ...thisAssignments(t, body, CLASS_BOUNDS)] : [];
        return shapeNamed(nm >= 0 ? textOf(t, nm) : "default", "class", { members, heritage });
    };
    /** An object literal's property: its member; none for a spread or a computed key, which leave the list open. */
    const OBJECT_MEMBERS = lookup<(p: number) => Member[]>({
        method_definition: (p) => [{ name: propName(t, child(t, p, "name")), static: false, kind: accessor(t, p) ?? "method", unit: unitOf(p, p), value: p, typeNode: -1 }],
        pair: (p) => {
            const k = child(t, p, "key");
            const v = child(t, p, "value");
            return t.type[k] === "computed_property_name" ? [] : [{ name: propName(t, k), static: false, kind: "pair", unit: unitOf(p, unwrap(t, v)), value: v, typeNode: -1 }];
        },
        shorthand_property_identifier: (p) => [{ name: textOf(t, p), static: false, kind: "shorthand", value: p, typeNode: -1 }],
    });
    const objectShape = (n: number): Shape => {
        const parts = namedChildren(t, n);
        const open = parts.some((p) => t.type[p] === "spread_element" || (t.type[p] === "pair" && t.type[child(t, p, "key")] === "computed_property_name"));
        return shapeNamed("{}", "object", { members: parts.flatMap((p) => OBJECT_MEMBERS(t.type[p])?.(p) ?? []), open });
    };
    const namespaceShape = (n: number) => shapeNamed(propName(t, child(t, n, "name")), "namespace");
    /** By node type: the shape a node declares. Made per file: the handlers read its units. */
    const SHAPES = lookup<(n: number) => Shape>({
        class_declaration: classShape,
        abstract_class_declaration: classShape,
        class: classShape,
        interface_declaration: (n) => shapeNamed(textOf(t, child(t, n, "name")), "interface", { heritage: namedChildren(t, childOfType(t, n, "extends_type_clause")), ...typeMembers(t, child(t, n, "body")) }),
        object_type: (n) => shapeNamed("{}", "interface", typeMembers(t, n)),
        object: objectShape,
        internal_module: namespaceShape,
        module: namespaceShape,
    });

    return { shapeOf: SHAPES };
};

const unitFinder = (units: readonly Unit[]): UnitOf => {
    const byNode = new Map(units.map((u) => [u.node, u]));
    const byValue = new Map(units.filter((u) => u.valueNode >= 0).map((u) => [u.valueNode, u]));
    return (node, value) => byNode.get(node) ?? (value >= 0 ? byValue.get(value) : undefined);
};

/** A module-level function declaration's or function-valued const's shape: it may be a constructor. */
const functionShape = (t: Flat, u: Unit): Shape => {
    const body = child(t, u.valueNode, "body");
    return shapeNamed(u.name, "function", { members: body >= 0 ? thisAssignments(t, body, FUNCTION_BOUNDS) : [] });
};

export const shapesOf = (t: Flat, units: readonly Unit[]): ShapeFacts => {
    const unitOf = unitFinder(units);
    const { shapeOf } = createShapeReader(t, unitOf);
    const declared = nodesWhere(t, (n) => shapeOf(t.type[n]) !== undefined).flatMap((n): [number, Shape][] => {
        const make = shapeOf(t.type[n]);
        return make ? [[n, make(n)]] : [];
    });
    const functions = units.filter((u) => !u.parent && u.kind === "function" && u.valueNode >= 0).map((u): [number, Shape] => [u.valueNode, functionShape(t, u)]);
    const protoAliases = protoAliasesOf(t);
    return { shapes: new Map([...declared, ...functions]), protoAliases, assignments: assignmentsOf(t, protoAliases, unitOf) };
};
