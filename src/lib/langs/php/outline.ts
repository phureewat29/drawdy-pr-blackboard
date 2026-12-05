// Class, method and function names are keyed lowercase, as PHP compares them; property names keep their case.

import type { RulesImport } from "../../engine/rule-table.ts";
import { minBy, partition } from "../../../vendor/es-toolkit.ts";
import { getOrThrow, groupToMap } from "../../core/maps.ts";
import { ancestorOfType, child, namedChildren, nodesWhere, subtree, textOf, type Flat } from "../../engine/syntax.ts";
import { perTree } from "../../core/memo.ts";
import { CLASS_KINDS, classNameNode, modifiers, nameText, type ClassKind } from "./nodes.ts";
import { useClauses } from "./rules.ts";

/** `alias` is lowercase; `at` is the offset it applies from. */
type Use = { alias: string; target: string; at: number; node: number };

type Stretch = { ns: string; start: number; end: number };

type Space = Stretch & { uses: Use[] };

/** `node` is a method's declaration but a property's written type, -1 for none. */
export type Member = { node: number; vis: "public" | "protected" | "private"; isStatic: boolean; isAbstract: boolean };

export type ClassDecl = {
    node: number;
    kind: ClassKind;
    /** Case as written. */
    fqn: string;
    /** Runs whenever its file does: a statement of the file or its namespace, not in an `if`, a block or a function. */
    top: boolean;
    isAbstract: boolean;
    /** Name nodes; an interface's `extends` are its interfaces, not its parents. */
    parents: number[];
    interfaces: number[];
    traits: number[];
    /** Method names a trait `use` block adapts (`insteadof`, `as`): those its traits give are unknown. */
    adapted: Set<string>;
    /** Null where two declare one name. */
    methods: Map<string, Member | null>;
    props: Map<string, Member>;
};

/** `functions`: the file's `use function` aliases, each to its full name. */
export type Outline = { spaces: Space[]; byNode: Map<number, ClassDecl>; functions: Map<string, string> };

/** `vis` is who may read it: a property's `private(set)` limits only its writes. */
const member = (t: Flat, n: number, node: number): Member => {
    const m = modifiers(t, n);
    return { node, vis: (["private", "protected"] as const).find((v) => m.has(v)) ?? "public", isStatic: m.has("static"), isAbstract: m.has("abstract") };
};

const atTop = (t: Flat, n: number): boolean => {
    const p = t.parent[n];
    return p === 0 || (t.type[p] === "compound_statement" && t.type[t.parent[p]] === "namespace_definition");
};

const namesIn = (t: Flat, n: number | undefined): number[] => (n === undefined ? [] : namedChildren(t, n).map((c) => classNameNode(t, c)).filter((c) => c >= 0));

const propertiesOf = (t: Flat, m: number): [string, Member][] => {
    if (t.type[m] === "property_declaration") return namedChildren(t, m).filter((el) => t.type[el] === "property_element").map((el) => [textOf(t, child(t, el, "name")).slice(1), member(t, m, child(t, m, "type"))]);
    if (t.type[m] !== "method_declaration" || textOf(t, child(t, m, "name")).toLowerCase() !== "__construct") return [];
    const promoted = namedChildren(t, child(t, m, "parameters")).filter((p) => t.type[p] === "property_promotion_parameter" && t.type[child(t, p, "name")] === "variable_name");
    return promoted.map((p) => [textOf(t, child(t, p, "name")).slice(1), member(t, p, child(t, p, "type"))]);
};

const classOf = (t: Flat, n: number, ns: string): ClassDecl => {
    const kind = getOrThrow(CLASS_KINDS, t.type[n]);
    const name = textOf(t, child(t, n, "name"));
    const kids = namedChildren(t, n);
    const base = namesIn(t, kids.find((c) => t.type[c] === "base_clause"));
    const iface = kind === "interface";
    const body = namedChildren(t, child(t, n, "body"));
    const ofType = (type: string): number[] => body.filter((m) => t.type[m] === type);
    const [adaptations, traits] = partition(ofType("use_declaration").flatMap((m) => namedChildren(t, m)), (c) => t.type[c] === "use_list");
    const methods = groupToMap(ofType("method_declaration"), (m) => textOf(t, child(t, m, "name")).toLowerCase());
    // An interface's methods are abstract, written so or not.
    const method = (m: number): Member => {
        const x = member(t, m, m);
        return { ...x, isAbstract: x.isAbstract || iface };
    };
    return {
        node: n,
        kind,
        fqn: name && inNamespace(ns, name),
        top: atTop(t, n),
        isAbstract: modifiers(t, n).has("abstract"),
        parents: iface ? [] : base,
        interfaces: iface ? base : namesIn(t, kids.find((c) => t.type[c] === "class_interface_clause")),
        traits,
        // Every name an adaptation writes: the methods and their aliases.
        adapted: new Set(adaptations.flatMap((c) => subtree(t, c).filter((x) => t.type[x] === "name")).map((x) => textOf(t, x).toLowerCase())),
        methods: new Map([...methods].map(([key, [m, ...twins]]): [string, Member | null] => [key, twins.length > 0 ? null : method(m)])),
        props: new Map(body.flatMap((m) => propertiesOf(t, m))),
    };
};

const USE_CLAUSE: ReadonlySet<string> = new Set(["namespace_use_clause"]);

/** "class", or the `function` or `const` keyword on the clause or its statement. */
const useKind = (t: Flat, i: RulesImport): string => {
    const type = [child(t, ancestorOfType(t, i.node, USE_CLAUSE), "type"), child(t, i.stmt, "type")].find((x) => x >= 0);
    return type === undefined ? "class" : textOf(t, type).toLowerCase();
};

export const inNamespace = (ns: string, name: string): string => (ns ? `${ns}\\${name}` : name);

const innermost = <S extends Stretch>(spaces: readonly S[], at: number): S => minBy(spaces.filter((s) => s.start <= at && at < s.end), (s) => s.end - s.start) ?? spaces[0];

export const spaceAt = (o: Outline, at: number): Space => innermost(o.spaces, at);

export const outlineOf = perTree((t: Flat): Outline => {
    const defs = namedChildren(t, 0).filter((n) => t.type[n] === "namespace_definition");
    const unbraced = defs.filter((n) => child(t, n, "body") < 0);
    // `namespace A;` runs up to the next one; code before the first is the global namespace's.
    const until = (i: number): number => (i < unbraced.length ? t.start[unbraced[i]] : t.text.length);
    const stretches: Stretch[] = [
        { ns: "", start: 0, end: until(0) },
        ...defs.map((n): Stretch => {
            const ns = nameText(t, child(t, n, "name"));
            const body = child(t, n, "body");
            return body >= 0 ? { ns, start: t.start[body], end: t.end[body] } : { ns, start: t.end[n], end: until(unbraced.indexOf(n) + 1) };
        }),
    ];
    const clauses = useClauses(t).map((i) => ({ i, kind: useKind(t, i), target: inNamespace(i.spec, i.name) }));
    const usesIn = (s: Stretch): Use[] =>
        clauses.filter(({ i, kind }) => kind === "class" && innermost(stretches, t.start[i.stmt]) === s).map(({ i, target }) => ({ alias: i.local.toLowerCase(), target, at: t.start[i.stmt], node: i.node }));
    return {
        spaces: stretches.map((s) => ({ ...s, uses: usesIn(s) })),
        byNode: new Map(nodesWhere(t, (n) => CLASS_KINDS.has(t.type[n])).map((n) => [n, classOf(t, n, innermost(stretches, t.start[n]).ns)])),
        functions: new Map(clauses.filter(({ kind }) => kind === "function").map(({ i, target }) => [i.local.toLowerCase(), target.toLowerCase()])),
    };
});
