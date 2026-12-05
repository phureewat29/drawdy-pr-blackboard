import { lookup, pushTo } from "../../core/maps.ts";
import { childOfType, children, hasToken, isComment, namedChildren, textOf, type Flat } from "../../engine/syntax.ts";
import { perTree } from "../../core/memo.ts";
import { leadingAnnotations } from "./doubt.ts";
import { annotationName, argOf, classKind, classParams, initOf, modifiersOf, nameOf } from "./nodes.ts";

export type Param = { name: string; node: number; type: number; def: boolean; vararg: boolean };

export type DeclKind = "class" | "interface" | "enum" | "annotation" | "object" | "companion" | "entry" | "fun" | "prop" | "ctor" | "alias";

export type Decl = {
    kind: DeclKind;
    name: string;
    node: number;
    mods: Set<string>;
    owner: ClassDecl | null;
    params: Param[];
    /** An extension's receiver type, or -1. */
    receiver: number;
    /** The written type: a property's, a function's result; -1 when none is written. */
    type: number;
    /** A property's initializer, or a function's expression body, or -1. */
    init: number;
    typeParams: string[];
    /** A property with a getter or a delegate: its value isn't what it was set to. */
    getter?: boolean;
    delegated?: boolean;
    /** The annotations it writes, by their last name (`Deprecated`, `KtorDsl`). */
    annotations: string[];
    /** `@Deprecated(level = DeprecationLevel.HIDDEN)`: no call sees it. */
    hidden?: boolean;
};

/** `call`: the superclass's constructor call, -1 for none; `by`: a delegate implements it. */
export type WrittenSuper = { type: number; call: number; by: boolean };

export type ClassDecl = Decl & {
    body: number;
    members: Map<string, Decl[]>;
    supers: WrittenSuper[];
    companion: ClassDecl | null;
    /** Its constructors: the primary (written, or implied when the class writes no constructor), then the secondary ones. */
    ctors: Decl[];
};

export type Import = { path: string[]; alias: string | null; star: boolean; nameNode: number };

export type Outline = {
    pkg: string;
    imports: Import[];
    /** The paths alias imports rename: a star import brings none by its own name. */
    renamed: ReadonlySet<string>;
    /** Every declaration outside function bodies, in order; those inside are locals, met in the code around a name. */
    decls: Decl[];
    top: Map<string, Decl[]>;
    classes: ClassDecl[];
    byNode: Map<number, Decl>;
};

const typeParamsOf = (t: Flat, n: number): string[] => {
    const tp = childOfType(t, n, "type_parameters");
    return tp < 0 ? [] : namedChildren(t, tp).flatMap((p) => (t.type[p] === "type_parameter" ? [nameOf(t, childOfType(t, p, "identifier"))] : []));
};

const TYPES: ReadonlySet<string> = new Set(["user_type", "nullable_type", "function_type", "parenthesized_type", "non_nullable_type"]);

const writtenType = (t: Flat, n: number): number => namedChildren(t, n).find((x) => TYPES.has(t.type[x])) ?? -1;

const superOf = (t: Flat, n: number): WrittenSuper => {
    if (t.type[n] === "constructor_invocation") return { type: writtenType(t, n), call: n, by: false };
    return t.type[n] === "explicit_delegation" ? { type: writtenType(t, n), call: -1, by: true } : { type: n, call: -1, by: false };
};

/** `function_value_parameters` holds each parameter's modifiers before it and its default after it. */
export const paramsOf = (t: Flat, list: number): Param[] => {
    const out: Param[] = [];
    if (list < 0) return out;
    let vararg = false;
    let last: Param | null = null;
    let afterEq = false;
    // hot path: a one-pass scanner over the list's children, whose state is what came before: the modifiers before a parameter, the `=` after it.
    for (let c = t.first[list]; c >= 0; c = t.next[c]) {
        const ty = t.type[c];
        if (ty === "parameter_modifiers") {
            vararg = textOf(t, c).split(/\s+/).includes("vararg");
            continue;
        }
        if (ty === "parameter") {
            const name = childOfType(t, c, "identifier");
            last = { name: name >= 0 ? nameOf(t, name) : "", node: c, type: writtenType(t, c), def: false, vararg };
            out.push(last);
            vararg = false;
            afterEq = false;
            continue;
        }
        if (ty === "=") afterEq = true;
        if (!t.named[c]) continue;
        if (afterEq && last) {
            last.def = true;
            afterEq = false;
        }
    }
    return out;
};

const classParamOf = (t: Flat, p: number): Param => {
    const name = childOfType(t, p, "identifier");
    return { name: name >= 0 ? nameOf(t, name) : "", node: p, type: writtenType(t, p), def: hasToken(t, p, "="), vararg: modifiersOf(t, p).has("vararg") };
};

const declaresProp = (t: Flat, p: number): boolean => hasToken(t, p, "val") || hasToken(t, p, "var");

const blank = (kind: DeclKind, name: string, node: number, mods: Set<string>, owner: ClassDecl | null): Decl => ({ kind, name, node, mods, owner, params: [], receiver: -1, type: -1, init: -1, typeParams: [], annotations: [] });

/** The type written before a function's or property's name: its receiver. */
const receiverOf = (t: Flat, n: number, before: number): number => {
    const kids = children(t, n);
    const end = kids.indexOf(before);
    return kids.slice(0, end < 0 ? kids.length : end).findLast((c) => TYPES.has(t.type[c])) ?? -1;
};

const packageOf = (t: Flat): string => {
    const header = childOfType(t, 0, "package_header");
    return header >= 0 ? namedChildren(t, header).map((q) => namedChildren(t, q).map((i) => nameOf(t, i)).join(".")).join(".") : "";
};

const importsIn = (t: Flat): Import[] =>
    namedChildren(t, 0)
        .filter((c) => t.type[c] === "import")
        .flatMap((c): Import[] => {
            const q = childOfType(t, c, "qualified_identifier");
            if (q < 0) return [];
            const ids = namedChildren(t, q).filter((i) => t.type[i] === "identifier");
            const star = hasToken(t, c, "*") || /\.\s*\*\s*$/.test(textOf(t, c));
            const aliasNode = namedChildren(t, c).find((x) => t.type[x] === "identifier") ?? -1;
            return [{ path: ids.map((i) => nameOf(t, i)), alias: aliasNode >= 0 ? nameOf(t, aliasNode) : null, star, nameNode: ids[ids.length - 1] ?? -1 }];
        });

/** A class, an object or a companion as its header declares it; a companion is `Companion` by default. */
const classDeclOf = (t: Flat, n: number, kind: DeclKind, owner: ClassDecl | null): ClassDecl => {
    const companion = t.type[n] === "companion_object";
    const id = companion ? (namedChildren(t, n).find((x) => t.type[x] === "identifier") ?? -1) : childOfType(t, n, "identifier");
    const name = companion && id < 0 ? "Companion" : nameOf(t, id);
    const body = namedChildren(t, n).find((x) => t.type[x] === "class_body" || t.type[x] === "enum_class_body") ?? -1;
    // `fun interface`: its `fun` is a token of the declaration, not a modifier.
    const funInterface = t.type[n] === "class_declaration" && hasToken(t, n, "fun");
    const mods = new Set([...modifiersOf(t, n), ...(funInterface ? ["fun"] : [])]);
    const specs = childOfType(t, n, "delegation_specifiers");
    const supers = (specs >= 0 ? namedChildren(t, specs) : []).flatMap((s) => {
        const inner = namedChildren(t, s).find((x) => t.type[x] !== "annotation") ?? -1;
        return inner >= 0 ? [superOf(t, inner)] : [];
    });
    return { ...blank(kind, name, n, mods, owner), typeParams: typeParamsOf(t, n), body, members: new Map(), supers, companion: null, ctors: [] };
};

/** The result type and an expression body come after the parameters; null without a name. */
const funDeclOf = (t: Flat, m: number, owner: ClassDecl | null): Decl | null => {
    const name = namedChildren(t, m).find((x) => t.field[x] === "name") ?? -1;
    if (name < 0) return null;
    const params = childOfType(t, m, "function_value_parameters");
    const kids = children(t, m);
    const after = params >= 0 ? kids.slice(kids.indexOf(params) + 1) : [];
    const bodyAt = after.findIndex((c) => t.type[c] === "function_body");
    const expr = bodyAt < 0 ? -1 : (namedChildren(t, after[bodyAt])[0] ?? -1);
    return {
        ...blank("fun", nameOf(t, name), m, modifiersOf(t, m), owner),
        params: paramsOf(t, params),
        receiver: receiverOf(t, m, name),
        typeParams: typeParamsOf(t, m),
        type: (bodyAt < 0 ? after : after.slice(0, bodyAt)).findLast((c) => TYPES.has(t.type[c])) ?? -1,
        init: expr >= 0 && t.type[expr] !== "block" ? expr : -1,
    };
};

const propDeclOf = (t: Flat, m: number, owner: ClassDecl | null): Decl | null => {
    const v = childOfType(t, m, "variable_declaration");
    const name = v >= 0 ? childOfType(t, v, "identifier") : -1;
    if (name < 0) return null;
    return { ...blank("prop", nameOf(t, name), m, modifiersOf(t, m), owner), receiver: receiverOf(t, m, v), typeParams: typeParamsOf(t, m), type: writtenType(t, v), getter: childOfType(t, m, "getter") >= 0, delegated: childOfType(t, m, "property_delegate") >= 0, init: initOf(t, m) };
};

const entryDeclOf = (t: Flat, m: number, owner: ClassDecl | null): Decl | null => {
    const name = owner ? childOfType(t, m, "identifier") : -1;
    return name >= 0 ? blank("entry", nameOf(t, name), m, modifiersOf(t, m), owner) : null;
};

const aliasDeclOf = (t: Flat, m: number, owner: ClassDecl | null): Decl | null => {
    const name = namedChildren(t, m).find((x) => t.field[x] === "type" && t.type[x] === "identifier") ?? -1;
    return name >= 0 ? { ...blank("alias", nameOf(t, name), m, modifiersOf(t, m), owner), typeParams: typeParamsOf(t, m) } : null;
};

const MEMBER_DECLS = lookup<(t: Flat, m: number, owner: ClassDecl | null) => Decl | null>({
    function_declaration: funDeclOf,
    property_declaration: propDeclOf,
    enum_entry: entryDeclOf,
    type_alias: aliasDeclOf,
});

/** One walk over every declaration outside function bodies, building the class graph in place (members point at their owners). */
const read = (t: Flat): Outline => {
    const decls: Decl[] = [];
    const top = new Map<string, Decl[]>();
    const classes: ClassDecl[] = [];
    const byNode = new Map<number, Decl>();

    const annotate = (d: Decl) => {
        const { names, hidden } = annotationsOf(t, d.node);
        d.annotations.push(...names);
        if (hidden) d.hidden = true;
    };
    const add = (d: Decl) => {
        annotate(d);
        decls.push(d);
        byNode.set(d.node, d);
        pushTo(d.owner ? d.owner.members : top, d.name, d);
    };
    /** A constructor, which is its class's and no member. */
    const addCtor = (cls: ClassDecl, d: Decl) => {
        annotate(d);
        cls.ctors.push(d);
        byNode.set(d.node, d);
    };
    const addImplied = (cls: ClassDecl) => cls.ctors.push(blank("ctor", cls.name, cls.node, new Set(), null));

    const addPrimary = (cls: ClassDecl, pc: number) => {
        const ps = classParams(t, cls.node);
        addCtor(cls, { ...blank("ctor", cls.name, pc, modifiersOf(t, pc), null), params: ps.map((p) => classParamOf(t, p)) });
        ps.filter((x) => declaresProp(t, x)).forEach((p) => {
            const name = childOfType(t, p, "identifier");
            if (name >= 0) add({ ...blank("prop", nameOf(t, name), p, modifiersOf(t, p), cls), type: writtenType(t, p) });
        });
    };

    const walkClass = (cls: ClassDecl) => {
        const pc = childOfType(t, cls.node, "primary_constructor");
        if (pc >= 0) addPrimary(cls, pc);
        if (cls.body >= 0) namedChildren(t, cls.body).forEach((m) => walkMember(m, cls));
        if (pc < 0 && cls.ctors.length === 0 && (cls.kind === "class" || cls.kind === "enum")) addImplied(cls);
    };

    const addClass = (cls: ClassDecl, owner: ClassDecl | null) => {
        add(cls);
        classes.push(cls);
        if (cls.kind === "companion" && owner) owner.companion = cls;
        walkClass(cls);
    };

    const walkMember = (m: number, owner: ClassDecl | null) => {
        switch (t.type[m]) {
            case "class_declaration":
                return addClass(classDeclOf(t, m, classKind(t, m), owner), owner);
            case "object_declaration":
                return addClass(classDeclOf(t, m, "object", owner), owner);
            case "companion_object":
                return addClass(classDeclOf(t, m, "companion", owner), owner);
            case "secondary_constructor": {
                if (!owner) return;
                const d: Decl = { ...blank("ctor", owner.name, m, modifiersOf(t, m), null), params: paramsOf(t, childOfType(t, m, "function_value_parameters")) };
                addCtor(owner, d);
                decls.push(d);
                return;
            }
        }
        const d = MEMBER_DECLS(t.type[m])?.(t, m, owner);
        if (d) add(d);
    };

    namedChildren(t, 0).forEach((c) => walkMember(c, null));
    const imports = importsIn(t);
    return { pkg: packageOf(t), imports, renamed: new Set(imports.filter((i) => !i.star && i.alias !== null).map((i) => i.path.join("."))), decls, top, classes, byNode };
};

/** An annotation, and its arguments when tree-sitter reads them apart (-1: not apart). */
type Written = { a: number; args: number };

/** `@A(x)` read apart as `@A` and `(x)`, several in a row. */
const apart = (t: Flat, x: number): Written[] => {
    const kids = namedChildren(t, x);
    return kids.flatMap((c, i) => {
        if (t.type[c] === "annotation") return [{ a: c, args: t.type[kids[i + 1]] === "parenthesized_expression" ? kids[i + 1] : -1 }];
        return t.type[c] === "annotated_expression" ? apart(t, c) : [];
    });
};

/** A declaration's annotations by last name, its modifiers' and those read apart on the lines before it, and whether one hides it (`@Deprecated(…, level = DeprecationLevel.HIDDEN)`). */
const annotationsOf = (t: Flat, node: number): { names: string[]; hidden: boolean } => {
    const m = childOfType(t, node, "modifiers");
    const own = (m >= 0 ? namedChildren(t, m) : []).filter((a) => t.type[a] === "annotation").map((a): Written => ({ a, args: -1 }));
    const siblings = t.parent[node] >= 0 ? children(t, t.parent[node]) : [];
    // Nearest first, up to the first that isn't annotations alone.
    const before = siblings
        .slice(0, siblings.indexOf(node))
        .filter((x) => t.named[x] && !isComment(t, x))
        .reverse();
    const stop = before.findIndex((x) => !leadingAnnotations(t, x));
    const found = [...own, ...(stop < 0 ? before : before.slice(0, stop)).flatMap((x) => apart(t, x))].map((w) => ({ ...w, name: annotationName(t, w.a) })).filter((w) => w.name);
    return { names: found.map((w) => w.name), hidden: found.some((w) => w.name === "Deprecated" && (w.args >= 0 ? hidesArgs(t, w.args) : hidesLevel(t, w.a))) };
};

const hidesArgs = (t: Flat, paren: number): boolean => /\blevel\s*=\s*([\w.]*\.)?HIDDEN\s*$/.test(textOf(t, paren).replace(/^\(|\)$/g, "").trim());

/** Whether a `@Deprecated` annotation's level, `level = DeprecationLevel.HIDDEN` or its third argument, hides the declaration. */
const hidesLevel = (t: Flat, a: number): boolean => {
    const inv = childOfType(t, a, "constructor_invocation");
    const vargs = inv >= 0 ? childOfType(t, inv, "value_arguments") : -1;
    if (vargs < 0) return false;
    const args = namedChildren(t, vargs).filter((x) => t.type[x] === "value_argument");
    const level = args.find((x) => argOf(t, x).name === "level") ?? (args.length >= 3 && args.slice(0, 3).every((x) => argOf(t, x).name === null) ? args[2] : -1);
    return level >= 0 && /(^|\.)\s*HIDDEN$/.test(textOf(t, argOf(t, level).value).trim());
};

export const outlineOf = perTree(read);

const CLASSY = new Set<DeclKind>(["class", "interface", "enum", "annotation", "object", "companion"]);

export const isClass = (d: Decl): d is ClassDecl => CLASSY.has(d.kind);

export const importName = (i: Import): string => i.alias ?? i.path[i.path.length - 1];

export const importsOf = (o: Outline, name: string): Import[] => o.imports.filter((i) => !i.star && importName(i) === name);

export const starsOf = (o: Outline, name: string): Import[] => o.imports.filter((i) => i.star && !o.renamed.has([...i.path, name].join(".")));

