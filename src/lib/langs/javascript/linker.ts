import { noop } from "../../../vendor/es-toolkit.ts";
import { dirOf } from "../../core/paths.ts";
import { textOf, type Flat } from "../../engine/syntax.ts";
import type { OwnLinker, OwnSession } from "../../engine/pack.ts";
import { componentInput } from "./components.ts";
import { factsOf } from "./facts.ts";
import type { FileFacts } from "./facts/file-facts.ts";
import { JAVASCRIPT, TYPESCRIPT } from "./index.ts";
import { repairCallSignatures } from "./repair.ts";
import { resolveAll } from "./resolve.ts";
import { builtinRule } from "./resolve/builtins.ts";
import { implementations, moduleCandidates, type PathMapping } from "./resolve/paths.ts";
import { tsconfigs } from "./tsconfig.ts";

const requires = (text: string) => /^\s*(const|let|var)\b[^=]*=\s*require\s*\(\s*["'][^"']+["']\s*\)\s*;?\s*$/.test(text);

/** The statements that import, by type: `import`, `export … from`, and a `const x = require(…)` alone. */
const IMPORTS = new Map<string, (text: string) => boolean>([
    ["import_statement", () => true],
    ["export_statement", (text) => /\bfrom\s*["']/.test(text) && !/^export\s+(default\s+)?(async\s+)?(function|class|const|let|var|interface|type|enum)\b/.test(text)],
    ["lexical_declaration", requires],
    ["variable_declaration", requires],
]);

const isImport = (t: Flat, n: number): boolean => IMPORTS.get(t.type[n])?.(textOf(t, n)) ?? false;

const session = (read: (path: string) => Promise<string | null>): OwnSession => {
    const configs = tsconfigs(read);
    /** What the configs give the read tier's hooks: set by start() and settle(), read by the hooks after them. */
    const fromConfigs: { mappings: Promise<unknown>; paths: (from: string) => readonly PathMapping[] } = { mappings: Promise.resolve(), paths: () => [] };
    /** What each followed import's candidates answered with, by importing file and specifier: the file it names, read or not. */
    const answers = new Map<string, string | null>();
    return {
        start: (changed) => {
            fromConfigs.mappings = Promise.all(changed.map((path) => configs.mappingsFor(dirOf(path))));
            // Handled now, so a failure waits for more(), which meets it.
            fromConfigs.mappings.catch(noop);
        },
        more: async () => {
            await fromConfigs.mappings;
            return [...configs.typings].sort();
        },
        settle: async () => {
            fromConfigs.paths = await configs.settle();
        },
        imports: (f: FileFacts, first) =>
            f.specifiers.map(async (spec) => {
                const found = await first(moduleCandidates(f.path, spec, fromConfigs.paths(f.path)).candidates);
                // A declaration file stands for the JavaScript beside it, the code that runs: that one, when it's there.
                const answer = found !== null && implementations(found).length > 0 ? ((await first(implementations(found))) ?? found) : found;
                answers.set(`${f.path}\0${spec}`, answer);
                return answer;
            }),
        link: (files: readonly FileFacts[], pr, changed, exists) =>
            resolveAll(files, changed, { paths: fromConfigs.paths, builtin: builtinRule(pr, changed), answered: (from, spec) => answers.get(`${from}\0${spec}`), exists }),
    };
};

export const JS_LINKER: OwnLinker = {
    kind: "own",
    packs: [TYPESCRIPT, JAVASCRIPT],
    prepare: (grammar, text) => (grammar === "typescript" ? repairCallSignatures(text) : text),
    blocks: { extensions: ["vue", "svelte"], input: componentInput },
    isImport,
    index: factsOf,
    session,
};
