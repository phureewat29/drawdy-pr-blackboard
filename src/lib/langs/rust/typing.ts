import type { Hint, Typing, TypeName } from "../../engine/rule-resolution.ts";
import { child, namedChildren, textOf, type Flat } from "../../engine/syntax.ts";
import { wordSet } from "../../core/text.ts";
import { selfClass } from "./nodes.ts";
import { lookup } from "../../core/maps.ts";

const pointee = (t: Flat, n: number): TypeName | null => typeName(t, child(t, n, "type"));

const TYPE_NAMES = lookup<(t: Flat, n: number) => TypeName | null>({
    type_identifier: (t, n) => (textOf(t, n) === "Self" ? { kind: "self" } : { kind: "name", node: n }),
    reference_type: pointee,
    pointer_type: pointee,
    generic_type: (t, n) => {
        const inner = child(t, n, "type");
        return inner >= 0 && t.type[inner] === "type_identifier" && textOf(t, inner) === "Self" ? { kind: "self" } : typeName(t, inner);
    },
    scoped_type_identifier: (t, n) => ({ kind: "qualified", qualifier: child(t, n, "path"), name: textOf(t, child(t, n, "name")) }),
});

const typeName = (t: Flat, n: number): TypeName | null => (n < 0 ? null : (TYPE_NAMES(t.type[n])?.(t, n) ?? null));

const named = (t: Flat, e: number): Hint => (textOf(t, e) === "Self" ? { kind: "selfclass" } : { kind: "name", node: e });
const pathed = (t: Flat, e: number): Hint | null => (child(t, e, "path") >= 0 ? { kind: "path", qualifier: child(t, e, "path"), name: textOf(t, child(t, e, "name")) } : null);

const HINTS = lookup<(t: Flat, e: number) => Hint | null>({
    self: () => ({ kind: "self" }),
    identifier: named,
    type_identifier: named,
    field_expression: (t, e) => ({ kind: "member", object: child(t, e, "value"), name: textOf(t, child(t, e, "field")) }),
    scoped_identifier: pathed,
    scoped_type_identifier: pathed,
    generic_function: (t, e) => hint(t, child(t, e, "function")),
    call_expression: (t, e) => {
        const fn = child(t, e, "function");
        return { kind: "call", callee: fn >= 0 && t.type[fn] === "generic_function" ? child(t, fn, "function") : fn };
    },
    struct_expression: (t, e) => ({ kind: "new", type: child(t, e, "name") }),
    reference_expression: (t, e) => hint(t, child(t, e, "value")),
    parenthesized_expression: (t, e) => hint(t, namedChildren(t, e)[0] ?? -1),
});

const hint = (t: Flat, e: number): Hint | null => HINTS(t.type[e])?.(t, e) ?? null;

const PRELUDE = wordSet(
    "Some None Ok Err Box Vec String Option Result drop Default Clone Copy Send Sync Sized ToString ToOwned Into From Iterator IntoIterator Fn FnMut FnOnce Drop PartialEq Eq PartialOrd Ord AsRef AsMut Debug std core alloc"
);

export const RUST_TYPING: Typing = {
    hint,
    typeName,
    returnType: (t, n) => (t.type[n] === "function_item" ? child(t, n, "return_type") : -1),
    // An impl's methods belong to the type it implements; only an inherent impl lends them, as a trait may be implemented anywhere.
    ownerType: (t, n) => (t.type[n] === "impl_item" ? child(t, n, "type") : -1),
    ownsMembers: (t, n) => t.type[n] !== "impl_item" || child(t, n, "trait") < 0,
    nests: (t, n) => t.type[n] === "trait_item",
    fields: (t, n) => {
        if (t.type[n] !== "struct_item") return [];
        const body = child(t, n, "body");
        if (body < 0 || t.type[body] !== "field_declaration_list") return [];
        return namedChildren(t, body)
            .filter((fd) => t.type[fd] === "field_declaration")
            .map((fd) => ({ name: textOf(t, child(t, fd, "name")), typeNode: child(t, fd, "type"), init: -1, onSelf: false }));
    },
    members: "declared",
    unreadTypes: "module",
    builtins: PRELUDE,
    selfClass,
};
