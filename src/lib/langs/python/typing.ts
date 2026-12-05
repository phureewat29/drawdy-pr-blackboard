import { isNotNil } from "../../../vendor/es-toolkit.ts";
import type { Field, Hint, Typing, TypeName } from "../../engine/rule-resolution.ts";
import { child, closest, findNode, namedChildren, nodesWhere, subtree, textOf, type Flat } from "../../engine/syntax.ts";
import { perTree } from "../../core/memo.ts";
import { wordSet } from "../../core/text.ts";
import { annotationName, attributeTargets, classOfMethod, decorators, inClassBody, isOverload } from "./nodes.ts";
import { lookup } from "../../core/maps.ts";

const unwrapType = (t: Flat, n: number): number => (n >= 0 && (t.type[n] === "type" || t.type[n] === "parenthesized_expression") ? unwrapType(t, namedChildren(t, n)[0] ?? -1) : n);

/** `Optional[X]` is an X; `Box[T]`, a Box. */
const subscripted = (t: Flat, n: number): TypeName | null => {
    const head = namedChildren(t, n)[0];
    if (head === undefined) return null;
    if (!/^(typing\.)?Optional$/.test(textOf(t, head))) return t.type[head] === "identifier" || t.type[head] === "attribute" ? typeName(t, head) : null;
    const args = namedChildren(t, n)
        .slice(1)
        .flatMap((a) => (t.type[a] === "type_parameter" ? namedChildren(t, a) : [a]));
    return args.length === 1 ? typeName(t, args[0]) : null;
};

const TYPE_NAMES = lookup<(t: Flat, n: number) => TypeName | null>({
    identifier: (_, n) => ({ kind: "name", node: n }),
    // `"Config"`: a forward reference, read as the name it holds.
    string: (t, n) => {
        const content = namedChildren(t, n)[1];
        return content !== undefined && annotationName(t, content) ? { kind: "name", node: content } : null;
    },
    attribute: (t, n) => ({ kind: "qualified", qualifier: child(t, n, "object"), name: textOf(t, child(t, n, "attribute")) }),
    // `X | None`, `None | X`.
    binary_operator: (t, n) => {
        const real = [child(t, n, "left"), child(t, n, "right")].map((s) => unwrapType(t, s)).filter((s) => s >= 0 && textOf(t, s) !== "None");
        return real.length === 1 ? typeName(t, real[0]) : null;
    },
    generic_type: subscripted,
    subscript: subscripted,
});

const typeName = (t: Flat, typeNode: number): TypeName | null => {
    const n = unwrapType(t, typeNode);
    return n < 0 ? null : (TYPE_NAMES(t.type[n])?.(t, n) ?? null);
};

const HINTS = lookup<(t: Flat, e: number) => Hint | null>({
    identifier: (_, e) => ({ kind: "name", node: e }),
    attribute: (t, e) => ({ kind: "member", object: child(t, e, "object"), name: textOf(t, child(t, e, "attribute")) }),
    call: (t, e) => {
        const fn = child(t, e, "function");
        // `super()`, with no arguments: the method's class, read from its bases on.
        if (fn >= 0 && t.type[fn] === "identifier" && textOf(t, fn) === "super" && namedChildren(t, child(t, e, "arguments")).length === 0) return { kind: "super" };
        return { kind: "call", callee: fn };
    },
    parenthesized_expression: (t, e) => {
        const inner = namedChildren(t, e)[0];
        return inner !== undefined ? hint(t, inner) : null;
    },
});

const hint = (t: Flat, e: number): Hint | null => HINTS(t.type[e])?.(t, e) ?? null;

const declaredField = (t: Flat, st: number): Field[] => {
    const a = t.type[st] === "expression_statement" ? namedChildren(t, st)[0] : undefined;
    if (a === undefined || t.type[a] !== "assignment") return [];
    const left = child(t, a, "left");
    return left >= 0 && t.type[left] === "identifier" && child(t, a, "type") >= 0 ? [{ name: textOf(t, left), typeNode: child(t, a, "type"), init: -1, onSelf: false }] : [];
};

/** `self.x = v` in a class's own methods, through any function nested in one, where self is the method's first parameter. */
const setOnSelf = (t: Flat, cls: number, n: number): Field[] => {
    const fn = closest(t, t.parent[n], (x) => x === cls || (t.type[x] === "function_definition" && classOfMethod(t, x) === cls));
    if (fn < 0 || fn === cls) return [];
    const first = namedChildren(t, child(t, fn, "parameters"))[0];
    if (first === undefined || t.type[first] !== "identifier") return [];
    const left = child(t, n, "left");
    return attributeTargets(t, left).flatMap((target): Field[] => {
        const obj = child(t, target, "object");
        if (obj < 0 || t.type[obj] !== "identifier" || textOf(t, obj) !== textOf(t, first)) return [];
        const single = target === left && t.type[n] === "assignment";
        const type = single ? child(t, n, "type") : -1;
        return [{ name: textOf(t, child(t, target, "attribute")), typeNode: type, init: single && type < 0 ? child(t, n, "right") : -1, onSelf: true }];
    });
};

const fields = (t: Flat, cls: number): Field[] => {
    const body = child(t, cls, "body");
    if (body < 0) return [];
    const assignments = subtree(t, body).filter((n) => t.type[n] === "assignment" || t.type[n] === "augmented_assignment");
    return [...namedChildren(t, body).flatMap((st) => declaredField(t, st)), ...assignments.flatMap((n) => setOnSelf(t, cls, n))];
};

const SELF_BOUNDS: ReadonlySet<string> = new Set(["function_definition", "lambda", "class_definition"]);

/** The class of the method right around a node; none in a function nested in a method. */
const selfClass = (t: Flat, n: number): number => {
    const x = closest(t, t.parent[n], (y) => SELF_BOUNDS.has(t.type[y]));
    return x >= 0 && t.type[x] === "function_definition" ? classOfMethod(t, x) : -1;
};

const literal = (t: Flat, n: number): string | null => {
    if (t.type[n] !== "string") return null;
    const parts = namedChildren(t, n);
    if (parts.length === 2) return "";
    return parts.length === 3 && t.type[parts[1]] === "string_content" ? textOf(t, parts[1]) : null;
};

/** Assigned, added to or changed through a method: a read of `__all__` proves nothing either way. */
const setsAll = (t: Flat, n: number): boolean => {
    const p = t.type[t.parent[n]];
    return ((p === "assignment" || p === "augmented_assignment") && t.field[n] === "left") || (p === "attribute" && t.field[n] === "object");
};

/** What `from m import *` takes from a module: the names of a literal `__all__`, else every name without a leading underscore; "unknown" when `__all__` is built some other way. */
const starNamesOf = perTree((t: Flat): ((name: string) => boolean) | "unknown" => {
    const sets = nodesWhere(t, (n) => t.type[n] === "identifier" && textOf(t, n) === "__all__" && setsAll(t, n));
    if (sets.length === 0) return (name) => !name.startsWith("_");
    const p = t.parent[sets[0]];
    if (sets.length > 1 || t.type[p] !== "assignment" || t.parent[t.parent[p]] !== 0) return "unknown";
    const right = child(t, p, "right");
    const items = right >= 0 && (t.type[right] === "list" || t.type[right] === "tuple") ? namedChildren(t, right).map((c) => literal(t, c)) : [null];
    const known = items.filter(isNotNil);
    if (known.length < items.length) return "unknown";
    const all = new Set(known);
    return (name) => all.has(name);
});

const BUILTINS = wordSet(
    "abs all any ascii bin bool breakpoint bytearray bytes callable chr classmethod compile complex delattr dict dir divmod enumerate eval exec filter float format frozenset getattr globals hasattr hash help hex id input int isinstance issubclass iter len list locals map max memoryview min next object oct open ord pow print property range repr reversed round set setattr slice sorted staticmethod str sum super tuple type vars zip __import__ NotImplemented Ellipsis None True False"
);

const defersAnnotations = perTree((t: Flat): boolean => findNode(t, (n) => t.type[n] === "future_import_statement" && /\bannotations\b/.test(textOf(t, n))) >= 0);

const ANNOTATION_BOUNDS = new Set(["function_definition", "lambda", "class_definition", "block"]);

const annotationAt = (t: Flat, n: number, is: (x: number) => boolean): number => {
    const x = closest(t, n, (y) => is(y) || ANNOTATION_BOUNDS.has(t.type[y]));
    return x >= 0 && is(x) ? x : -1;
};

const inClassAnnotation = (t: Flat, n: number): boolean => {
    const x = annotationAt(t, n, (x) => t.type[x] === "type" && t.field[x] === "type" && t.type[t.parent[x]] === "assignment");
    const stmt = x >= 0 ? t.parent[t.parent[x]] : -1;
    return stmt >= 0 && t.type[stmt] === "expression_statement" && inClassBody(t, stmt);
};

const annotatedFunction = (t: Flat, x: number): number => {
    const p = t.parent[x];
    if (t.type[p] === "function_definition" && t.field[x] === "return_type") return p;
    return (t.type[p] === "typed_parameter" || t.type[p] === "typed_default_parameter") && t.field[x] === "type" ? t.parent[t.parent[p]] : -1;
};

const inMethodAnnotation = (t: Flat, n: number): boolean => {
    const x = annotationAt(t, n, (x) => t.type[x] === "type");
    const fn = x < 0 ? -1 : annotatedFunction(t, x);
    if (fn < 0 || t.type[fn] !== "function_definition") return false;
    const up = t.parent[fn];
    return inClassBody(t, up >= 0 && t.type[up] === "decorated_definition" ? up : fn);
};

export const PYTHON_TYPING: Typing = {
    hint,
    typeName,
    // An `@overload` group's result depends on the call: unknown.
    returnType: (t, n) => (t.type[n] === "function_definition" && !isOverload(t, n) ? child(t, n, "return_type") : -1),
    property: (t, n) => t.type[n] === "function_definition" && decorators(t, n).some((d) => /^(?:functools\.)?(?:property|cached_property)$/.test(d)),
    nests: () => true,
    fields: (t, n) => (t.type[n] === "class_definition" ? fields(t, n) : []),
    members: "class-body",
    unreadTypes: "unknown",
    builtins: BUILTINS,
    selfClass,
    starNames: (f) => starNamesOf(f.flat),
    // Deferred, a class body's annotation is read once the body ran (Python 3.14 defers them all, so without the future import the version decides).
    // A method's annotations, deferred, are read in the module (`get_type_hints`) or the class (type checkers): a class binding below them names nothing sure.
    deferredAnnotation: (t, n) => {
        if (inClassAnnotation(t, n)) return defersAnnotations(t) ? "deferred" : "unknown";
        return inMethodAnnotation(t, n) ? "unknown" : null;
    },
};
