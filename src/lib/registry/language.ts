/** What kind of file a path is, from its name alone. */

import { PACKS } from "./packs.ts";
import type { LanguagePack } from "../engine/pack.ts";
import { extensionOf, fileName } from "../core/paths.ts";

// A pack's id (`ts`, `py`), or `text` for a file no pack reads.
export type Language = string;

const BY_ID = new Map(PACKS.map((p) => [p.id, p]));
// Maps, not records: a PR names the keys (`x.constructor`, a fence named `__proto__`).
const EXTENSIONS = new Map(PACKS.flatMap((p) => p.extensions.map((e) => [e, p.id] as const)));
const FENCES = new Map(PACKS.flatMap((p) => (p.fences ?? []).map((f) => [f, p.id] as const)));
const GRAMMARS = new Map(PACKS.flatMap((p) => (p.grammars ?? []).flatMap((g) => g.extensions.map((e) => [e, g.name] as const))));
const GRAMMAR_PACKS = new Map(PACKS.flatMap((p) => (p.grammars ?? []).map((g) => [g.name, p] as const)));
const TYPED = new Set(PACKS.flatMap((p) => (p.grammars ?? []).flatMap((g) => (g.typedMethods ? g.extensions : []))));

export const packById = (id: Language): LanguagePack | undefined => BY_ID.get(id);

export const packOfGrammar = (grammar: string): LanguagePack | undefined => GRAMMAR_PACKS.get(grammar);

export const languageOf = (path: string): Language => {
    const name = fileName(path);
    return PACKS.find((p) => p.names?.test(name))?.id ?? EXTENSIONS.get(extensionOf(name)) ?? "text";
};

// Method cards named with their type, `Server.Start()`, as the grammar's linker names them.
export const typedMethods = (path: string): boolean => TYPED.has(extensionOf(path));

export const languageOfFence = (info: string | undefined): Language => {
    const name = (info ?? "").trim().split(/\s+/)[0].toLowerCase();
    return FENCES.get(name) ?? EXTENSIONS.get(name) ?? "text";
};

export const grammarOf = (path: string): string | null => GRAMMARS.get(extensionOf(path)) ?? null;

// `test` folds to its case names, `docs` and `config` show after the code, `generated` folds.
export type FileRole = "code" | "test" | "docs" | "config" | "generated";

const GENERATED = [
    /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|go\.sum|poetry\.lock|uv\.lock|Pipfile\.lock|Gemfile\.lock|composer\.lock|Podfile\.lock|flake\.lock)$/,
    /(^|\/)(dist|build|out|vendor|third_party|node_modules|generated|__generated__)\//,
    /\.(min\.(js|css)|map|snap|pb\.go|lock)$/,
    /(^|\/)__snapshots__\//,
    /\.generated\.[^/]+$/,
];

const TEST = [/(^|\/)(__tests__|__mocks__|tests?|spec|specs|e2e|testdata|fixtures)\//i, /\.(test|spec|e2e)\.[^/]+$/i, ...PACKS.flatMap((p) => p.tests ?? [])];

const DOCS = [/\.(md|mdx|rst|txt|adoc)$/i, /(^|\/)(docs?|documentation)\//i, /(^|\/)(LICENSE|CHANGELOG|README|CONTRIBUTING)(\.[^/]*)?$/i];

const CONFIG = [
    /\.(json|jsonc|ya?ml|toml|ini|cfg|conf|env|properties|lock)$/i,
    /(^|\/)\.[^/]+$/,
    /(^|\/)[^/]*\.config\.[^/]+$/,
    /(^|\/)(Dockerfile|Makefile|Procfile)$/,
    // Tooling and agent folders (`.github/`, `.claude/`, `.vscode/`, `.devcontainer/`): not the change itself.
    /(^|\/)\.[^/]+\//,
];

// The first role whose patterns match wins.
const ROLES: readonly (readonly [FileRole, readonly RegExp[]])[] = [
    ["generated", GENERATED],
    ["test", TEST],
    ["docs", DOCS],
    ["config", CONFIG],
];

export const roleOf = (path: string): FileRole => ROLES.find(([, patterns]) => patterns.some((re) => re.test(path)))?.[0] ?? "code";
