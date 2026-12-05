/** The driver never imports this: it reaches every linker. */

import { indexFile, isRulesFile, type RulesFile, type RulesSite } from "../engine/rule-table.ts";
import { invariant, memoize } from "../../vendor/es-toolkit.ts";
import { LINKERS } from "./linkers.ts";
import type { Facts, Linker, Named, Ref, Resolver, RulesLinker } from "../engine/pack.ts";
import { grammarOf, packOfGrammar } from "../registry/language.ts";
import { extensionOf } from "../core/paths.ts";
import type { PrRef } from "../github/pr-ref.ts";
import type { Sources } from "./sources.ts";
import type { ParseInput, Syntax } from "../engine/syntax.ts";

const BY_PACK = new Map(LINKERS.flatMap((l) => l.packs.map((p) => [p, l] as const)));
const BY_EXTENSION = new Map(LINKERS.flatMap((l) => [...l.packs.flatMap((p) => (p.grammars ?? []).flatMap((g) => g.extensions)), ...(l.blocks?.extensions ?? [])].map((e) => [e, l] as const)));

export const linkerOfGrammar = (grammar: string): Linker | undefined => {
    const pack = packOfGrammar(grammar);
    return pack && BY_PACK.get(pack);
};

export const linkerOf = (path: string): Linker | undefined => BY_EXTENSION.get(extensionOf(path));

export const parseInputOf = (path: string, text: string): ParseInput | null => {
    const blocks = linkerOf(path)?.blocks;
    if (blocks?.extensions.includes(extensionOf(path))) return blocks.input(path, text);
    const grammar = grammarOf(path);
    return grammar ? { grammar, text } : null;
};

export const rulesLinkerOf = (path: string): RulesLinker | undefined => {
    const linker = linkerOf(path);
    return linker?.kind === "rules" ? linker : undefined;
};

// Null when no parser reads the file: another language, `@flow`, too many errors, or blocks that can't be read cleanly.
export const parseFile = (syntax: Syntax, path: string, text: string): Facts | null => {
    const linker = linkerOf(path);
    const input = parseInputOf(path, text);
    const t = input && syntax.parse(path, text, input);
    if (!t || !linker) return null;
    return linker.kind === "rules" ? indexFile(path, t, linker.rules) : linker.index(path, t);
};

// `exists` is undefined for a path never asked.
type RulesFiles = { files: readonly RulesFile[]; text: (path: string) => string | undefined; exists: (path: string) => boolean | undefined; paths: readonly string[] };

const resolverOf = (f: RulesFile): Resolver => {
    const rules = rulesLinkerOf(f.path);
    invariant(rules, `no rule table reads ${f.path}`);
    return rules.resolver;
};

export const resolveRules = ({ files, text, exists, paths }: RulesFiles): Ref[] => {
    const program = memoize((r: Resolver) => r.program(files.filter((g) => resolverOf(g) === r), { known: files.map((g) => g.path), text, exists, paths }));
    return files.flatMap((f) => refsOf(f, program(resolverOf(f))));
};

const refsOf = (f: RulesFile, named: (f: RulesFile, s: RulesSite) => Named): Ref[] =>
    f.sites.flatMap((s) => named(f, s).flatMap(({ ref, units, alt }) => (units.length > 0 ? [{ path: f.path, start: s.start, line: s.line, ref, units, ...(alt ? { alt } : {}) }] : [])));

export const resolveAll = (pr: PrRef, changed: ReadonlySet<string>, sources: Sources): Ref[] => {
    const parsed = [...sources.facts.values()];
    const own = [...sources.sessions].flatMap(([linker, session]) => session.link(parsed.filter((f) => linkerOf(f.path) === linker), pr, changed, sources.exists));
    return [...own, ...resolveRules({ files: parsed.filter(isRulesFile), text: (path) => sources.texts.get(path), exists: sources.exists, paths: [...sources.texts.keys()] })];
};
