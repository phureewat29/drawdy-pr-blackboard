import type { RulesFile } from "../../engine/rule-table.ts";
import { groupToMap } from "../../core/maps.ts";
import { child, nodesWhere, textOf, type Flat } from "../../engine/syntax.ts";
import type { Unit } from "../../engine/pack.ts";
import { assertionsOf, type Assertion } from "./narrowing.ts";
import { modifiers } from "./nodes.ts";
import { inNamespace, outlineOf, spaceAt, type ClassDecl, type Outline } from "./outline.ts";

export type PFile = { f: RulesFile; t: Flat; o: Outline; classes: Map<number, PClass> };

export type PClass = { file: PFile; d: ClassDecl; unit: Unit | undefined };

/** A function or a method; `name` is lowercase. */
export type Declaration = { pf: PFile; n: number; name: string };

export type Files = ReturnType<typeof indexFiles>;

const DECLARATIONS: ReadonlySet<string> = new Set(["function_definition", "method_declaration"]);

const readFile = (f: RulesFile): PFile => {
    const pf: PFile = { f, t: f.flat, o: outlineOf(f.flat), classes: new Map() };
    pf.classes = new Map([...pf.o.byNode.values()].map((d) => [d.node, { file: pf, d, unit: f.unitByNode.get(d.node) }]));
    return pf;
};

const declarationsOf = (pf: PFile): Declaration[] => nodesWhere(pf.t, (n) => DECLARATIONS.has(pf.t.type[n])).map((n) => ({ pf, n, name: textOf(pf.t, child(pf.t, n, "name")).toLowerCase() }));

/** One resolution's files: class-likes and functions by lowercase full name, PHPDoc assertions and private methods by lowercase name. */
export const indexFiles = (files: readonly RulesFile[]) => {
    const read = files.map(readFile);
    const pfiles = new Map(read.map((pf) => [pf.f.path, pf]));
    const declarations = [...pfiles.values()].flatMap(declarationsOf);
    const isFunction = ({ pf, n }: Declaration): boolean => pf.t.type[n] === "function_definition";
    const fullName = ({ pf, n, name }: Declaration): string => inNamespace(spaceAt(pf.o, pf.t.start[n]).ns.toLowerCase(), name);
    const classes = groupToMap(read.flatMap((pf) => [...pf.classes.values()]).filter((c) => c.d.fqn), (c) => c.d.fqn.toLowerCase());
    const functions = groupToMap(declarations.filter(isFunction), fullName);
    const asserted = declarations.flatMap(({ pf, n, name }) => assertionsOf(pf.t, n).map((a): [string, Assertion] => [name, a]));
    const asserts = new Map([...groupToMap(asserted, ([name]) => name)].map(([name, pairs]) => [name, pairs.map(([, a]) => a)]));
    const privates = new Set(declarations.filter((d) => !isFunction(d) && modifiers(d.pf.t, d.n).has("private")).map((d) => d.name));
    return { pfiles, classes, functions, asserts, privates };
};
