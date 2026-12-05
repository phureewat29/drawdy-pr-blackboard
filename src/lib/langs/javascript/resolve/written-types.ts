import { lookup } from "../../../core/maps.ts";
import type { CycleScope } from "../../../core/memo.ts";
import { child, namedChildren, textOf, type Flat } from "../../../engine/syntax.ts";
import { scopeAt, type FileFacts } from "../facts/file-facts.ts";
import { docTypeParts, templatesAt, typedefAt } from "../facts/jsdoc.ts";
import { firstStringArgument, propName } from "../facts/nodes.ts";
import { bindingOf, NS, TYPE, VALUE } from "../facts/bindings.ts";
import type { Context } from "./context.ts";
import { asSide, external, hasSides, intersect, namespace, NONE, perNode, shaped, unknown, type Val } from "./values.ts";

/** Utility types with their argument's members: `Partial<X>` has X's. */
const SAME_MEMBERS = new Set(["Partial", "Required", "Readonly", "NonNullable", "Pick", "Omit"]);
/** Utility types that compute a new type: unknown without a checker. */
const COMPUTED = new Set(["ReturnType", "Parameters", "ConstructorParameters", "Awaited", "ThisType", "ThisParameterType", "OmitThisParameter", "Extract", "Exclude", "Record", "InstanceType"]);

const flattenUnion = (t: Flat, n: number): number[] => (t.type[n] === "union_type" ? namedChildren(t, n).flatMap((c) => flattenUnion(t, c)) : [n]);

const memberChain = (t: Flat, e: number): { root: number; keys: string[] } => {
    if (t.type[e] !== "member_expression") return { root: e, keys: [] };
    const inner = memberChain(t, child(t, e, "object"));
    return { root: inner.root, keys: [...inner.keys, propName(t, child(t, e, "property"))] };
};

export const createWrittenTypes = ({ resolveModule, typeImport, bindingVal, evalExpr, memberOf }: Context, memos: CycleScope) => {
    const typeVal = perNode(memos, "no type", (f, n) => typeOf(f, n));

    const innerType = (f: FileFacts, n: number): Val => typeVal(f, namedChildren(f.flat, n)[0] ?? -1);

    const identifierType = (f: FileFacts, n: number): Val => {
        const name = textOf(f.flat, n);
        const b = bindingOf(scopeAt(f, n), name, TYPE);
        if (b) return asSide(bindingVal(f, b), "instance");
        // A global type: a built-in's members are no declaration here; a utility type's may be.
        return COMPUTED.has(name) || SAME_MEMBERS.has(name) ? unknown(`global type ${name}`) : external(`global type ${name}`);
    };

    /** A member not found in a namespace that is known is no type known. */
    const namespacedType = (f: FileFacts, n: number): Val => {
        const t = f.flat;
        const hit = memberOf(evalExpr(f, child(t, n, "module")), textOf(t, child(t, n, "name")));
        return hit.found === "no" && !hit.next.external ? unknown("namespace member type") : asSide(hit.next, "instance");
    };

    const unionType = (f: FileFacts, n: number): Val => {
        const t = f.flat;
        const parts = flattenUnion(t, n).filter((c) => !/^(null|undefined|void)$/.test(textOf(t, c)));
        if (parts.length === 0) return NONE;
        if (parts.length === 1) return typeVal(f, parts[0]);
        return { units: [], shapes: [], union: parts.map((c) => typeVal(f, c)) };
    };

    /** `T["k"]`. */
    const indexedType = (f: FileFacts, n: number): Val => {
        const t = f.flat;
        const [obj, idx] = namedChildren(t, n);
        const lit = idx !== undefined && t.type[idx] === "literal_type" ? namedChildren(t, idx)[0] : undefined;
        if (obj === undefined || lit === undefined || t.type[lit] !== "string") return unknown("indexed type");
        return memberOf(typeVal(f, obj), propName(t, lit)).next;
    };

    /** As TypeScript reads a JSDoc type: an instance of the class a name, a dotted name or `import('m').Name` gives, generics aside; anything else unknown. */
    const docTypeVal = (f: FileFacts, type: string, at: number): Val => {
        const parts = docTypeParts(type).map((p) => docNameVal(f, p, at));
        return parts.length > 1 ? { units: [], shapes: [], union: parts } : (parts[0] ?? NONE);
    };

    /** What a JSDoc name's first part names, or why nothing known. */
    const docHeadVal = (f: FileFacts, spec: string | undefined, name: string, at: number): Val | string => {
        if (spec !== undefined) {
            const target = resolveModule(f.path, spec);
            return target.path ? memberOf(namespace(target.path), name).next : `JSDoc type from '${spec}'`;
        }
        // A `@template` or `@typedef` of that name around it comes first: no class names it.
        if (templatesAt(f.flat, at).has(name) || typedefAt(f.flat, at, name)) return `JSDoc template or typedef ${name}`;
        const b = bindingOf(scopeAt(f, at), name, TYPE | VALUE | NS);
        return b ? bindingVal(f, b) : `JSDoc type ${name}`;
    };

    const docNameVal = (f: FileFacts, part: string, at: number): Val => {
        const m = /^(?:import\(\s*(['"])([^'"]+)\1\s*\)\.)?([A-Za-z_$][\w$]*)((?:\.[A-Za-z_$][\w$]*)*)\s*(?:<.*>)?$/.exec(part);
        if (!m) return unknown("a JSDoc type");
        const head = docHeadVal(f, m[2], m[3], at);
        if (typeof head === "string") return unknown(head);
        const v = (m[4] ? m[4].slice(1).split(".") : []).reduce((held, name) => memberOf(held, name).next, head);
        // Only a class or a constructor function names instances; a value used as a type is no type.
        return v.shapes.length > 0 && v.shapes.every((s) => hasSides(s.shape)) ? asSide(v, "instance") : unknown("JSDoc type naming no class");
    };

    /** `typeof e`: e's value; `typeof import("m").x`, the module's member. */
    const queryVal = (f: FileFacts, q: number): Val => {
        const t = f.flat;
        const { root, keys } = memberChain(t, q);
        if (t.type[root] !== "call_expression" || t.type[child(t, root, "function")] !== "import") return evalExpr(f, q);
        const spec = firstStringArgument(t, root);
        if (spec === null) return unknown("import type");
        return keys.reduce((v, k) => memberOf(v, k).next, typeImport(f.path, spec));
    };

    const genericType = (f: FileFacts, n: number): Val => {
        const t = f.flat;
        const name = child(t, n, "name");
        const nameText = name >= 0 ? textOf(t, name) : "";
        const first = namedChildren(t, child(t, n, "type_arguments"))[0];
        const global = first !== undefined && !bindingOf(scopeAt(f, n), nameText, TYPE);
        if (global && SAME_MEMBERS.has(nameText)) return typeVal(f, first);
        if (global && nameText === "InstanceType" && t.type[first] === "type_query") return asSide(typeVal(f, first), "instance");
        return typeVal(f, name);
    };

    const none = (): Val => NONE;

    /** What each kind of written type names. Made once per program: the handlers read its caches. */
    const TYPES = lookup<(f: FileFacts, n: number) => Val>({
        type_annotation: innerType,
        parenthesized_type: innerType,
        type_identifier: identifierType,
        generic_type: genericType,
        nested_type_identifier: namespacedType,
        union_type: unionType,
        intersection_type: (f, n) => intersect(...namedChildren(f.flat, n).map((c) => typeVal(f, c))),
        object_type: (f, n) => {
            const s = f.shapes.get(n);
            return s ? shaped(s, "instance", f) : NONE;
        },
        type_query: (f, n) => queryVal(f, namedChildren(f.flat, n)[0] ?? -1),
        lookup_type: indexedType,
        // `any` and `unknown` may be anything, so a value merged with one is unknown; other built-in types hold no declaration here.
        predefined_type: (f, n) => (/^(any|unknown)$/.test(textOf(f.flat, n)) ? unknown(`type ${textOf(f.flat, n)}`) : NONE),
        literal_type: none,
        function_type: none,
        constructor_type: none,
        array_type: none,
        tuple_type: none,
        template_literal_type: none,
    });
    const typeOf = (f: FileFacts, n: number): Val => TYPES(f.flat.type[n])?.(f, n) ?? unknown(`type ${f.flat.type[n]}`);

    return { typeVal, docTypeVal };
};
