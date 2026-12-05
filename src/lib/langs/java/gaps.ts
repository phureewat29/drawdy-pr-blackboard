// A gap is an ERROR node or a token tree-sitter supplied (MISSING, of no width): what code around it declares or names may not be what it writes.

import { afterSubtree, children, type Flat } from "../../engine/syntax.ts";
import { perTree } from "../../core/memo.ts";
import { TYPE_DECLARATIONS } from "./nodes.ts";

const gapsBefore = perTree((t: Flat): Int32Array =>
    t.type.reduce((before, type, n) => {
        before[n + 1] = before[n] + (type === "ERROR" || (n > 0 && t.start[n] === t.end[n]) ? 1 : 0);
        return before;
    }, new Int32Array(t.count + 1))
);

export const gapIn = (t: Flat, n: number): boolean => {
    if (n < 0) return false;
    const before = gapsBefore(t);
    return before[afterSubtree(t, n)] - before[n] > 0;
};

export const headerGap = (t: Flat, decl: number): boolean => children(t, decl).some((c) => t.field[c] !== "body" && gapIn(t, c));

/** A gap at the top, or in the package clause or an import, leaves the file's every name in doubt. */
const topGap = perTree((t: Flat): boolean => children(t, 0).some((c) => t.type[c] === "ERROR" || t.start[c] === t.end[c] || ((t.type[c] === "package_declaration" || t.type[c] === "import_declaration") && gapIn(t, c))));

const CLASS_BODIES = new Set(["class_body", "interface_body", "annotation_type_body", "enum_body", "enum_body_declarations"]);

const gapAround = (t: Flat, x: number): boolean => {
    const p = t.parent[x];
    if (p < 0) return false;
    if (CLASS_BODIES.has(t.type[p]) && (TYPE_DECLARATIONS.has(t.type[x]) ? headerGap(t, x) : gapIn(t, x))) return true;
    if (TYPE_DECLARATIONS.has(t.type[p]) && t.field[x] !== "body" && headerGap(t, p)) return true;
    return gapAround(t, p);
};

export const unsureAt = (t: Flat, n: number): boolean => topGap(t) || gapAround(t, n);
