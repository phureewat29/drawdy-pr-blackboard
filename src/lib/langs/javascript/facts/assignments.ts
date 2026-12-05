import { child, namedChildren, textOf, type Flat } from "../../../engine/syntax.ts";
import type { Unit } from "../../../engine/pack.ts";
import type { FileFacts } from "./file-facts.ts";
import { objectOf, propName, unwrap } from "./nodes.ts";

/** The unit a node is, or the one whose value it holds. */
export type UnitOf = (node: number, value: number) => Unit | undefined;

/** `X.prototype`, or `(X.prototype = {...})`: X's name. */
const prototypeOf = (t: Flat, expr: number): string | null => {
    const e = unwrap(t, expr);
    if (t.type[e] === "assignment_expression") return prototypeOf(t, child(t, e, "left"));
    if (t.type[e] !== "member_expression" || propName(t, child(t, e, "property")) !== "prototype") return null;
    const o = unwrap(t, child(t, e, "object"));
    return t.type[o] === "identifier" ? textOf(t, o) : null;
};

const DECLARATIONS: ReadonlySet<string> = new Set(["lexical_declaration", "variable_declaration"]);

export const protoAliasesOf = (t: Flat): Map<string, string> =>
    new Map(
        namedChildren(t, 0)
            .filter((s) => DECLARATIONS.has(t.type[s]))
            .flatMap((s) => namedChildren(t, s).filter((d) => t.type[d] === "variable_declarator"))
            .flatMap((d) => {
                const nm = child(t, d, "name");
                const owner = prototypeOf(t, child(t, d, "value"));
                return owner && t.type[nm] === "identifier" ? [[textOf(t, nm), owner] as const] : [];
            }),
    );

type Assignment = FileFacts["assignments"][number];

/** `Object.assign(X, { a, b: v })`: static members of X. */
const objectAssign = (t: Flat, call: number): Assignment[] => {
    const args = namedChildren(t, child(t, call, "arguments"));
    const target = unwrap(t, args[0] ?? -1);
    if (t.type[target] !== "identifier") return [];
    const owner = textOf(t, target);
    return args
        .slice(1)
        .map((a) => unwrap(t, a))
        .filter((obj) => t.type[obj] === "object")
        .flatMap((obj) => namedChildren(t, obj))
        .flatMap((p): Assignment[] => {
            if (t.type[p] === "shorthand_property_identifier") return [{ owner, proto: false, name: textOf(t, p), value: p }];
            if (t.type[p] !== "pair") return [];
            const k = child(t, p, "key");
            return t.type[k] !== "computed_property_name" ? [{ owner, proto: false, name: propName(t, k), value: child(t, p, "value") }] : [];
        });
};

/** `X.y = v` and `P.y = v`, `X.prototype.y = v`, and `X.prototype = {...}`, whose object's members join X's instances. */
const memberAssignment = (t: Flat, protoAliases: ReadonlyMap<string, string>, unitOf: UnitOf, s: number, e: number): Assignment[] => {
    const lhs = child(t, e, "left");
    const rhs = child(t, e, "right");
    if (t.type[lhs] !== "member_expression") return [];
    const name = propName(t, child(t, lhs, "property"));
    const obj = unwrap(t, child(t, lhs, "object"));
    const assigned = (owner: string, proto: boolean): Assignment[] => [{ owner, proto, name, value: rhs, unit: unitOf(s, unwrap(t, rhs)) }];
    if (t.type[obj] === "member_expression") {
        const o = unwrap(t, child(t, obj, "object"));
        return propName(t, child(t, obj, "property")) === "prototype" && t.type[o] === "identifier" ? assigned(textOf(t, o), true) : [];
    }
    if (t.type[obj] !== "identifier") return [];
    const on = textOf(t, obj);
    if (name !== "prototype") return assigned(protoAliases.get(on) ?? on, protoAliases.has(on));
    const o = objectOf(t, rhs);
    return o >= 0 ? [{ owner: on, proto: true, name: "*", value: o }] : [];
};

export const assignmentsOf = (t: Flat, protoAliases: ReadonlyMap<string, string>, unitOf: UnitOf): Assignment[] =>
    namedChildren(t, 0)
        .filter((s) => t.type[s] === "expression_statement")
        .flatMap((s) => {
            const e = namedChildren(t, s)[0];
            if (e === undefined) return [];
            if (t.type[e] === "call_expression") return /^Object(\.a|A)ssign$/.test(textOf(t, child(t, e, "function"))) ? objectAssign(t, e) : [];
            return t.type[e] === "assignment_expression" ? memberAssignment(t, protoAliases, unitOf, s, e) : [];
        });
