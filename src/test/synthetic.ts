import { isNotNil, range, sumBy, takeWhile, uniq } from "../vendor/es-toolkit.ts";
import type { PrFile, PrInfo } from "../lib/github/github.ts";
import { LIMITS } from "../lib/board/limits.ts";

/** A function in a synthetic source file: what it calls, and how it changed. */
type FakeFunction = {
    name: string;
    calls?: string[];
    /** Unchanged lines in its body, before the calls. */
    body?: number;
    change?: "new" | "changed" | "none";
    /** Makes one line this long, for a wide card. */
    wide?: number;
};

type FakeFile = { path: string; functions?: FakeFunction[]; text?: string[]; tests?: string[] };

const MARK = { ctx: " ", add: "+", del: "-" } as const;

type Kind = keyof typeof MARK;
type Line = { text: string; kind: Kind };

const as =
    (kind: Kind) =>
    (text: string): Line => ({ text, kind });

/** `to` as an import from `from`'s directory: `./options`, `../src/options`. */
const relative = (from: string, to: string) => {
    const a = from.split("/").slice(0, -1);
    const b = to.replace(/\.ts$/, "").split("/");
    const shared = takeWhile(range(Math.min(a.length, b.length - 1)), (i) => a[i] === b[i]).length;
    const up = a.slice(shared).map(() => "..");
    return [...(up.length > 0 ? up : ["."]), ...b.slice(shared)].join("/");
};

const functionLines = (fn: FakeFunction): Line[] => {
    const kind = fn.change === "new" ? "add" : "ctx";
    const total = fn.change === "changed" ? [as("del")("  const total = input * 1"), as("add")("  const total = input * 2")] : [as(kind)("  const total = input * 2")];
    return [
        ...["", `export function ${fn.name}(input: number): number {`, ...range(fn.body ?? 3).map((i) => `  const step${i} = input + ${i}`), ...(fn.wide ? [`  const label = "${"x".repeat(fn.wide)}"`] : [])].map(as(kind)),
        ...total,
        ...[...(fn.calls ?? []).map((callee) => `  ${callee}(total)`), "  return total", "}"].map(as(kind)),
    ];
};

/** A test file that imports the functions it checks from where they are defined. */
const testLines = (path: string, tests: string[], home: ReadonlyMap<string, string>): Line[] => [
    ...uniq(tests.map((name) => home.get(name)).filter(isNotNil)).map((from) => as("ctx")(`import { ${tests.filter((name) => home.get(name) === from).join(", ")} } from "${relative(path, from)}"`)),
    as("ctx")(`describe("${path}", () => {`),
    ...tests.flatMap((name) => [`  it("checks ${name}", () => {`, `    expect(${name}(1)).toBe(2)`, "  })"]).map(as("add")),
    as("ctx")("})"),
];

const linesOf = (f: FakeFile, home: ReadonlyMap<string, string>): Line[] => {
    if (f.functions) return [as("ctx")(`// ${f.path}`), ...f.functions.flatMap(functionLines)];
    if (f.tests) return testLines(f.path, f.tests, home);
    return (f.text ?? ["Docs."]).map(as("add"));
};

const textOf = (lines: readonly Line[], without: Kind) => lines.filter((l) => l.kind !== without).map((l) => l.text);

/** A file's patch, one hunk over the whole file, and its text after the change when it is code or tests. */
const fileOf = (f: FakeFile, home: ReadonlyMap<string, string>): { file: PrFile; head: string | null } => {
    const lines = linesOf(f, home);
    const head = textOf(lines, "del");
    const count = (kind: Kind) => lines.filter((l) => l.kind === kind).length;
    const patch = `@@ -1,${textOf(lines, "add").length} +1,${head.length} @@\n${lines.map((l) => `${MARK[l.kind]}${l.text}`).join("\n")}`;
    return { file: { path: f.path, status: "modified", additions: count("add"), deletions: count("del"), patch }, head: f.functions || f.tests ? head.join("\n") : null };
};

/**
 * A PR made up for tests and the preview: TypeScript files of functions that call each other, test files that import
 * and call them, and docs.
 */
export const syntheticPr = (title: string, files: readonly FakeFile[], body = "A made-up pull request for testing the board layout.") => {
    const home = new Map(files.flatMap((f) => (f.functions ?? []).map((fn) => [fn.name, f.path] as const)));
    const made = files.map((f) => fileOf(f, home));
    const prFiles = made.map(({ file }) => file);
    const raw = new Map(made.flatMap(({ file, head }) => (head === null ? [] : [[file.path, head] as const])));
    const pr: PrInfo = {
        ref: { owner: "example", name: "synthetic", number: 1 },
        url: "https://github.com/example/synthetic/pull/1",
        title,
        body,
        author: "tester",
        state: "open",
        headSha: "head",
        headRepo: "example/synthetic",
        private: false,
        additions: sumBy(prFiles, (f) => f.additions),
        deletions: sumBy(prFiles, (f) => f.deletions),
        changedFiles: prFiles.length,
    };
    return { pr, files: prFiles, raw };
};

/** A description with every Markdown block GitHub renders, and the HTML a description may hold that must never reach a card as it is. */
export const EVERY_BLOCK = [
    "<!-- Thanks for the pull request! Fill in the template below. -->",
    "# Parse options and render output",
    "Options are read **once**, _validated_, ~~cached~~ and passed down. See [the guide](https://example.com/guide) and `parseOptions()`; R&amp;D says 5 &lt; 6.",
    "## What changed",
    "- `readFlags()` normalizes each flag\n  - nested: `normalizeFlag()` is new\n- `validateOptions()` rejects unknown keys",
    "1. Read\n2. Validate\n3. Render",
    "- [x] Tests\n- [ ] Docs",
    "### Example",
    "```ts\nconst options = parseOptions(argv);\nrenderOutput(options); // prints rows\n```",
    "```diff\n- const total = input * 1\n+ const total = input * 2\n```",
    "| Flag | Default |\n|:-----|--------:|\n| `--wide` | false |\n| `--rows` | 20 |",
    "> A quote with *emphasis*.",
    "> [!WARNING]\n> Flags are now case-sensitive.",
    "---",
    "![a screenshot of the output](https://example.com/shot.png) and <img src=\"https://example.com/x.png\" alt=\"raw image\" onerror=\"alert(1)\">",
    "https://github.com/user-attachments/assets/0f1e2d3c-aaaa-bbbb-cccc-123456789abc",
    "<details><summary>Benchmarks</summary>\n\n<details><summary>Inner</summary>\n\nNested text.\n\n</details>\n\nOuter text.\n\n</details>",
    "<script>alert('x')</script><iframe src=\"https://example.com\"></iframe><p align=\"center\" onclick=\"steal()\">Centred<br>text</p>",
].join("\n\n");

/** Two threads, a cycle, a column of mixed widths, tests and docs, and a description with every Markdown block. */
export const twoThreads = () =>
    syntheticPr("feat: parse options and render output", [
        {
            path: "src/options.ts",
            functions: [
                { name: "parseOptions", calls: ["readFlags", "validateOptions"], change: "changed" },
                { name: "readFlags", calls: ["normalizeFlag"], change: "changed", wide: 90 },
                { name: "validateOptions", calls: ["normalizeFlag"], change: "changed" },
                { name: "normalizeFlag", change: "new" },
            ],
        },
        {
            path: "src/render.ts",
            functions: [
                { name: "renderOutput", calls: ["formatRows"], change: "changed" },
                { name: "formatRows", calls: ["padCells"], change: "changed" },
                { name: "padCells", calls: ["formatRows"], change: "changed" },
                { name: "writeBanner", change: "changed" },
            ],
        },
        { path: "src/options.test.ts", tests: ["parseOptions", "normalizeFlag"] },
        { path: "src/render.test.ts", tests: ["writeBanner"] },
        { path: "README.md", text: ["Use parseOptions to read flags."] },
    ], EVERY_BLOCK);

/** One caller of three helpers of very different widths: a column of mixed widths. */
export const mixedWidths = () =>
    syntheticPr("fix: a column of mixed widths", [
        {
            path: "src/mixed.ts",
            functions: [
                { name: "startJob", calls: ["shortHelper", "veryWideHelper", "middleHelper"], change: "changed" },
                { name: "shortHelper", change: "changed" },
                { name: "veryWideHelper", change: "changed", wide: 100 },
                { name: "middleHelper", change: "changed", wide: 40 },
            ],
        },
    ]);

/** More changes than a board holds: three threads of six, lone functions to one past the card limit, and docs. */
export const crowded = () =>
    syntheticPr("refactor: split the pipeline into steps", [
        ...range(3).map((t) => ({
            path: `src/thread${t}.ts`,
            functions: range(6).map((i) => ({ name: `step${t}x${i}`, calls: i < 5 ? [`step${t}x${i + 1}`] : [], change: "changed" as const })),
        })),
        ...range(LIMITS.cards - 18).map((i) => ({ path: `src/lone${String(i).padStart(3, "0")}.ts`, functions: [{ name: `alone${i}`, change: "changed" as const }] })),
        ...range(16).map((i) => ({ path: `docs/page${String(i).padStart(2, "0")}.md`, text: [`Page ${i}.`] })),
    ]);

/** 29 changed functions more than the board has room for, in four files, none calling another; with `docs`, a README too. */
export const pastTheLimit = (docs = false) =>
    syntheticPr("chore: touch every function", [
        ...Array.from({ length: 4 }, (_, f) => ({
            path: `src/part${f}.ts`,
            functions: Array.from({ length: (LIMITS.cards + 28) / 4 }, (_, i) => ({ name: `part${f}fn${i}`, change: "changed" as const })),
        })),
        ...(docs ? [{ path: "README.md", text: ["Notes."] }] : []),
    ]);
