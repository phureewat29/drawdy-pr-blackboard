import type { CycleScope } from "../../../core/memo.ts";
import { child } from "../../../engine/syntax.ts";
import type { Unit } from "../../../engine/pack.ts";
import type { Binding, FileFacts } from "../facts/file-facts.ts";
import { paramDocType, variableDocType } from "../facts/jsdoc.ts";
import { annotatedType, holderOf } from "../facts/nodes.ts";
import type { Context } from "./context.ts";
import { NONE, shaped, unknown, type Val } from "./values.ts";

/** A key a destructuring takes by position, a rest or an array element: its value is unknown. */
const positional = (key: string) => key === "..." || /^\d+$/.test(key);

/** A value along a destructuring's key path; null past a positional key. The keys before it are still followed: what the evaluator caches depends on the order it is asked in. */
export const alongPath = (v: Val, path: readonly string[], follow: (held: Val, key: string) => Val): Val | null => {
    const at = path.findIndex(positional);
    const held = path.slice(0, at < 0 ? path.length : at).reduce(follow, v);
    return at < 0 ? held : null;
};

/** The import a binding stands for: by its name token, or for an alias, by its local name. */
export const importOf = (f: FileFacts, b: Binding) => f.imports.find((i) => i.node === b.node || i.local === b.name);

const UNSET: Partial<Record<Binding["kind"], string>> = { param: "untyped parameter", catch: "caught value" };

const bindingDocType = (f: FileFacts, b: Binding): string | null => {
    if (!f.docTypes || b.typeNode >= 0 || b.path?.length) return null;
    return b.kind === "param" ? paramDocType(f.flat, b.node) : variableDocType(f.flat, f.flat.parent[b.node]);
};

export const createBindings = ({ importVal, evalExpr, typeVal, docTypeVal, memberOf }: Context, { perKey }: CycleScope) => {
    // A binding met again while its value is computed, round a cycle of imports, is unknown.
    const bindingVal = perKey(unknown("cycle"), (f: FileFacts, b: Binding) => bindingUncached(f, b));

    const bindingUncached = (f: FileFacts, b: Binding): Val => {
        if (b.kind === "import") {
            const entry = importOf(f, b);
            return entry ? importVal(f, entry) : unknown("import");
        }
        // A value with a declared type is what its type says, as TypeScript reads it: the object literal it starts as lends no members.
        if (b.unit) return b.unit.kind === "value" && b.typeNode >= 0 ? { ...typeVal(f, b.typeNode), units: [b.unit] } : unitVal(f, b.unit);
        switch (b.kind) {
            case "class":
                return staticSide(f, b.decl);
            case "type":
                return declaredType(f, b.decl);
            case "function":
            case "enum":
            case "namespace":
                return NONE;
            case "typeparam":
                return unknown("type parameter");
        }
        const doc = bindingDocType(f, b);
        if (doc !== null) return docTypeVal(f, doc, b.node);
        if (b.typeNode < 0 && b.init < 0) return unknown(UNSET[b.kind] ?? "variable without initializer");
        const declared = b.typeNode >= 0 ? typeVal(f, b.typeNode) : evalExpr(f, b.init);
        return alongPath(declared, b.path ?? [], (held, key) => memberOf(held, key).next) ?? unknown("destructured rest or array element");
    };

    const unitVal = (f: FileFacts, u: Unit): Val => {
        switch (u.kind) {
            case "class":
            case "function":
            case "namespace":
                return { ...staticSide(f, u.valueNode), units: [u] };
            case "type":
                return { ...declaredType(f, u.valueNode), units: [u] };
            case "value":
                return { ...valueUnitVal(f, u), units: [u] };
            case "method":
                return { units: [u], shapes: [] };
            default: {
                const unread: never = u.kind;
                return unread;
            }
        }
    };

    const staticSide = (f: FileFacts, node: number): Val => {
        const s = f.shapes.get(node);
        return s ? shaped(s, "static", f) : NONE;
    };

    const declaredType = (f: FileFacts, decl: number): Val => {
        const s = f.shapes.get(decl);
        if (s) return shaped(s, "instance", f);
        return f.flat.type[decl] === "type_alias_declaration" ? typeVal(f, child(f.flat, decl, "value")) : NONE;
    };

    const declaratorVal = (f: FileFacts, node: number): Val => {
        const t = f.flat;
        if (child(t, node, "type") >= 0) return typeVal(f, annotatedType(t, node));
        const doc = f.docTypes ? variableDocType(t, node) : null;
        return doc !== null ? docTypeVal(f, doc, node) : evalExpr(f, child(t, node, "value"));
    };

    /** A literal a type assertion or a call holds (`{…} as T`, `make({…})`) is what TypeScript types the assertion or the call as. */
    const objectVal = (f: FileFacts, node: number): Val => {
        const holder = holderOf(f.flat, node);
        if (holder !== node) return evalExpr(f, holder);
        const s = f.shapes.get(node);
        return s ? shaped(s, "instance", f) : NONE;
    };

    const valueUnitVal = (f: FileFacts, u: Unit): Val => {
        const t = f.flat;
        if (t.type[u.node] === "variable_declarator") return declaratorVal(f, u.node);
        if (t.type[u.valueNode] === "object") return objectVal(f, u.valueNode);
        return u.valueNode >= 0 ? evalExpr(f, u.valueNode) : NONE;
    };

    return { bindingVal };
};
