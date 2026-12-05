import type { Field, Hint, Typing } from "../../engine/rule-resolution.ts";
import { dirOf } from "../../core/paths.ts";
import { child, children, namedChildren, textOf, type Flat } from "../../engine/syntax.ts";
import { wordSet } from "../../core/text.ts";
import { reaches } from "./build.ts";
import { isTest } from "./modules.ts";
import { receiverType, typeName, typeNameText } from "./nodes.ts";
import { lookup } from "../../core/maps.ts";

const named = (_: Flat, e: number): Hint => ({ kind: "name", node: e });

const call = (t: Flat, e: number): Hint | null => {
    const fn = child(t, e, "function");
    if (fn < 0 || t.type[fn] !== "identifier" || textOf(t, fn) !== "new") return { kind: "call", callee: fn };
    // `new(T)` is a *T.
    const arg = namedChildren(t, child(t, e, "arguments"))[0];
    return arg !== undefined ? { kind: "new", type: arg } : null;
};

const HINTS = lookup<(t: Flat, e: number) => Hint | null>({
    identifier: named,
    package_identifier: named,
    selector_expression: (t, e) => ({ kind: "member", object: child(t, e, "operand"), name: textOf(t, child(t, e, "field")) }),
    call_expression: call,
    composite_literal: (t, e) => ({ kind: "new", type: child(t, e, "type") }),
    unary_expression: (t, e) => {
        const op = child(t, e, "operand");
        return textOf(t, e).startsWith("&") && op >= 0 && t.type[op] === "composite_literal" ? { kind: "new", type: child(t, op, "type") } : null;
    },
    parenthesized_expression: (t, e) => hint(t, namedChildren(t, e)[0] ?? -1),
});

const hint = (t: Flat, e: number): Hint | null => HINTS(t.type[e])?.(t, e) ?? null;

const returnType = (t: Flat, n: number, index = 0): number => {
    const r = child(t, n, "result");
    if (r < 0) return -1;
    if (t.type[r] !== "parameter_list") return index === 0 ? r : -1;
    // `(a, b int, err error)`: one result per name, or one for a type alone.
    const types = namedChildren(t, r).flatMap((p) => Array<number>(Math.max(1, children(t, p).filter((c) => t.field[c] === "name").length)).fill(child(t, p, "type")));
    return types[index] ?? -1;
};

const declaredFields = (t: Flat, fd: number): Field[] => {
    const type = child(t, fd, "type");
    const names = children(t, fd).filter((c) => t.field[c] === "name");
    if (names.length > 0) return names.map((c) => ({ name: textOf(t, c), typeNode: type, init: -1, onSelf: false }));
    // An embedded field is named after its type.
    const embedded = typeNameText(t, type);
    return embedded !== undefined ? [{ name: embedded, typeNode: type, init: -1, onSelf: false }] : [];
};

const fields = (t: Flat, n: number): Field[] => {
    if (t.type[n] !== "type_spec") return [];
    const st = child(t, n, "type");
    if (st < 0 || t.type[st] !== "struct_type") return [];
    const list = namedChildren(t, st).find((c) => t.type[c] === "field_declaration_list");
    if (list === undefined) return [];
    return namedChildren(t, list)
        .filter((fd) => t.type[fd] === "field_declaration")
        .flatMap((fd) => declaredFields(t, fd));
};

const PREDECLARED = wordSet(
    "append cap clear close complex copy delete imag len make max min new panic print println real recover bool byte comparable complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr any true false iota nil"
);

const ownName = (t: Flat): string | null => {
    const clause = namedChildren(t, 0).find((c) => t.type[c] === "package_clause");
    const name = clause !== undefined ? namedChildren(t, clause)[0] : undefined;
    return name !== undefined ? textOf(t, name) : null;
};

export const GO_TYPING: Typing = {
    hint,
    typeName,
    returnType,
    ownerType: (t, n) => (t.type[n] === "method_declaration" ? receiverType(t, n) : -1),
    nests: () => false,
    fields,
    packages: {
        keyOf: (path, t) => {
            const name = ownName(t);
            return name !== null ? `${dirOf(path)}#${name}` : null;
        },
        ownName,
        // Of twins for different builds, only the one this file's build holds.
        sees: (from, to) => (!isTest(to.path) || isTest(from.path)) && reaches(from, to),
    },
    members: "declared",
    unreadTypes: "unknown",
    builtins: PREDECLARED,
};
