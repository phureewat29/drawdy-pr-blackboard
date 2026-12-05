/** Node shapes of tree-sitter-go 0.25.0. */

import type { TypeName } from "../../engine/rule-resolution.ts";
import { child, namedChildren, textOf, type Flat } from "../../engine/syntax.ts";
import { lookup } from "../../core/maps.ts";

const inner = (t: Flat, n: number): TypeName | null => typeName(t, namedChildren(t, n)[0] ?? -1);

const TYPE_NAMES = lookup<(t: Flat, n: number) => TypeName | null>({
    type_identifier: (_, n) => ({ kind: "name", node: n }),
    pointer_type: inner,
    parenthesized_type: inner,
    generic_type: (t, n) => typeName(t, child(t, n, "type")),
    qualified_type: (t, n) => ({ kind: "qualified", qualifier: child(t, n, "package"), name: textOf(t, child(t, n, "name")) }),
});

export const typeName = (t: Flat, n: number): TypeName | null => (n < 0 ? null : (TYPE_NAMES(t.type[n])?.(t, n) ?? null));

export const typeNameText = (t: Flat, n: number): string | undefined => {
    const tn = typeName(t, n);
    if (tn?.kind === "name") return textOf(t, tn.node);
    return tn?.kind === "qualified" ? tn.name : undefined;
};

/** A method's receiver type, as written: `*Server`, `List[T]`. */
export const receiverType = (t: Flat, n: number): number => {
    const recv = namedChildren(t, child(t, n, "receiver"))[0];
    return recv !== undefined ? child(t, recv, "type") : -1;
};
