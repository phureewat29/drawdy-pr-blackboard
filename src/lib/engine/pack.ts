/**
 * The contract with each language: its `index.ts` exports a `LanguagePack`, its `linker.ts` a `Linker`. A pack reaches
 * the driver too, so it holds no parser code; a linker reaches the worker alone.
 */

import type { RulesFile, RulesSite, RuleTable } from "./rule-table.ts";
import type { PrRef } from "../github/pr-ref.ts";
import type { Flat, ParseInput } from "./syntax.ts";

export type LanguagePack = {
    /** Stable, since reviews store it (`ReviewFile.lang`): the usual extension, `py`, `rs`. */
    id: string;
    name: string;
    /** Lowercase, without the dot. */
    extensions: readonly string[];
    /** Whole file names, without folders: `/^Dockerfile$/i`. */
    names?: RegExp;
    /** Markdown fence names beside its extensions: `python`, `golang`. */
    fences?: readonly string[];
    /** With none, its files get cards from `lines` and no links. */
    grammars?: readonly Grammar[];
    /** `false` shows plain text. Without it, strings, numbers, calls and type names are coloured. */
    highlight?: Highlight | false;
    lines?: Lines;
    /** Test file names beside the folders (`tests/`) and suffixes (`.test.ts`) every language shares: `_test.go`. */
    tests?: readonly RegExp[];
    cases?: CaseRule;
    naming?: Naming;
};

/** Downloaded from jsDelivr and checked against `sha256` before it runs. */
type Grammar = {
    /** Also its kv-storage key (`wasm:<name>`). */
    name: string;
    /** A subset of its pack's. */
    extensions: readonly string[];
    /** The npm package and exact version that hold the wasm file. */
    package: string;
    version: string;
    file: string;
    /** In hex. */
    sha256: string;
    /** Its linker names a method's card with its type (`Server.Start()`); a header too narrow drops the type, never the method. */
    typedMethods?: true;
};

export type Highlight = {
    /** Separated by spaces. */
    keywords?: string;
    /** What opens a line comment: `//`, `#`, `--`. */
    comment?: string;
    /** Whether `/*` opens a block comment. */
    blocks?: true;
    /** `false`: a capitalised word is no type name (SQL). */
    types?: false;
    /** The characters that open a string; `"'\`` by default. */
    strings?: string;
};

export type UnitKind = "function" | "method" | "class" | "type" | "value" | "namespace";

export type LinePattern = {
    re: RegExp;
    kind: UnitKind;
    /** The group holding the name, 1 by default. */
    group?: number;
    /** The group naming the type a method belongs to: Go's receiver. */
    owner?: number;
    container?: true;
    /** Only a direct member of a container: a method. */
    inClassOnly?: true;
    /** Only at column 0: a module-level value. */
    topOnly?: true;
    /** A class field typed as a function across lines (`fetch: (`): only counts when the closing line opens a body. */
    arrowField?: true;
};

export type Lines = {
    /** Tried in order on each line; the first that matches declares. */
    patterns?: readonly LinePattern[];
    /** Every pattern starts with a keyword (`def`, `func`, `fn`), so a name after it is never a statement such as `if`. */
    keywordLed?: true;
    /** A line at a declaration's own indent that doesn't end it: Go's labels, which gofmt puts at column 0. */
    inside?: RegExp;
    /** Comment lines beside `//`, `/*` and `*`, which every language shares: `#` lines, Python's docstrings. */
    comments?: RegExp;
};

/**
 * The test case a changed line names, `group` for one holding others (`describe`). `null`: a case of the language's
 * that names none; `undefined`: none of its. Every pack's rule is tried on every test file, in `PACKS` order.
 */
export type CaseRule = (line: string, next: string | undefined) => { name: string; group: boolean } | null | undefined;

export type Naming = {
    /** What joins a member's type to its name: `.` gives `Store.delete()`, `::` gives `Request::new()`. Without it, `delete()`. */
    member?: string;
    /** The word before a container's name: `impl` gives `impl Request`. Without it, `class`. */
    container?: string;
};

export type Unit = {
    /** Unique in its file: `path:nameLine`; two on one line take their names, then a count (`uniqueId`). */
    id: string;
    path: string;
    name: string;
    /** How code reaches it: `Hono.onError`, `EventEmitterPrototype.once`, `module.exports.isAuditMode`. */
    qname: string;
    kind: UnitKind;
    /** Offsets of the declaration (modifiers and decorators in, comments out). */
    start: number;
    end: number;
    startLine: number;
    endLine: number;
    nameLine: number;
    /** First line of the comments attached above it. */
    docLine: number;
    nameStart: number;
    /** The id, not the name, of the unit it is a member of. */
    parent?: string;
    node: number;
    /** The function, class or object node that is its value; -1 when none. */
    valueNode: number;
};

/** How a reference refers: `call` reads as calls, `import` and `export` as imports, any other as uses. */
export type RefKind = "call" | "value" | "type" | "write" | "jsx" | "import" | "export" | "extends";

/** `new Foo()` uses the type and calls its constructor; `alt` is the class's card, standing in where the constructor has none. */
export type Named = { ref: RefKind; units: Unit[]; alt?: Unit }[];

export const named = (unit: Unit | null | undefined, ref: RefKind, alt?: Unit): Named => (unit ? [{ ref, units: [unit], ...(alt && alt !== unit ? { alt } : {}) }] : []);

/** `known`: the files parsed; `paths`: every path read, parsed or not; `exists`: undefined for a path never asked. */
export type ModuleContext = { known: Iterable<string>; text: (path: string) => string | undefined; exists: (path: string) => boolean | undefined; paths: Iterable<string> };

/** `level` counts a relative import's dots. */
export type ModuleFiles = (from: string, spec: string, level: number, ctx: ModuleContext) => string[];

/** Files the read tier tries in order until one answers, once one of `first` has answered. */
export type ModuleTry = { first?: readonly string[]; files: readonly string[] };

/** Given every rule-table file at once, what each site names. */
export type Resolver = { program: (files: readonly RulesFile[], ctx: ModuleContext) => (f: RulesFile, s: RulesSite) => Named };

export type Ref = { path: string; start: number; line: number; ref: RefKind; units: Unit[]; alt?: Unit };

/** `cardNames`: by unit id, for the units that have their own. */
export type Facts = { kind: Linker["kind"]; path: string; flat: Flat; units: Unit[]; cardNames?: ReadonlyMap<string, string> };

export type Linker = RulesLinker | OwnLinker;

type LinkerBase = {
    packs: readonly LanguagePack[];
    /** The text the parser reads in place of a file's, the same length, for a gap in a grammar: TypeScript's call signatures. */
    prepare?: (grammar: string, text: string) => string;
    /**
     * Files whose code sits in blocks (Vue's and Svelte's `<script>`): `input` gives the text to parse, the file's length
     * with all outside its blocks blank; null when its blocks can't be read cleanly, so the file gets line-pattern cards.
     */
    blocks?: { extensions: readonly string[]; input: (path: string, text: string) => ParseInput | null };
    /** Whether a node at a file's top level imports: a file card whose changed lines all sit in such nodes says `imports`. */
    isImport?: (t: Flat, node: number) => boolean;
    /** Names resolve only inside their own file (Rust, whose crate `mod` tree isn't read): a test file of its own links nothing, so isn't read. */
    local?: true;
};

/** Indexed by `rule-table.ts` and resolved by `rule-resolution.ts`; every such language is linked in one pass. */
export type RulesLinker = LinkerBase & {
    kind: "rules";
    /** The units query: its `definition.*` captures are the declarations a card can stand for. The grammar's own `tags.scm`, or a query of the pack's own where its package ships none. */
    units: string;
    rules: RuleTable;
    resolver: Resolver;
    /** Files read beside a changed file, the first that answers in each list: `go.mod` above a Go file. */
    configFiles?: (path: string) => string[][];
    /** The files a module may be read from, which the read tier tries for each import of a changed file (Python's, Go's); else the language says what it wants itself. */
    moduleFiles?: ModuleFiles;
    /** What the read tier tries for a module in place of every file `moduleFiles` may give: Python's roots, each tried deeper only where it holds the first name. */
    moduleTries?: (from: string, spec: string, level: number, ctx: ModuleContext) => ModuleTry[];
    /** Whether a module's file is a package, whose imported names may be its submodules: Python's `__init__.py`. */
    isPackage?: (path: string) => boolean;
    /** Files that make a folder a package, nearest first, read until one is missing: the `__init__.py` above a Python file. */
    packageMarkers?: (path: string) => string[];
    /** The files its names need (Java's imports, package types and supertypes): asked again after each round of reads until no path is new or `READ.imports` is spent. */
    wants?: (files: readonly RulesFile[], ctx: ModuleContext, changed: (path: string) => boolean) => string[];
};

/** JavaScript and TypeScript: it indexes, follows and links its files itself. Its hooks take the facts its `index` made. */
export type OwnLinker = LinkerBase & {
    kind: "own";
    /** A parsed file's facts; null when its tree can't be trusted after all (a component whose statements cross its blocks). */
    index(path: string, t: Flat): Facts | null;
    /** One PR's reading and linking, started before anything is read; `read` reads a path at the head commit once. */
    session(read: (path: string) => Promise<string | null>): OwnSession;
};

/** What an own linker does for one PR, at set points of the read tier (`sources.ts`), then at the link step. */
export type OwnSession = {
    /** Before the changed files are read: those of its packs that parse, in reading order. */
    start?(paths: readonly string[]): void;
    /** Once the changed files are read: more files to read and parse, in this order (the typings a tsconfig names). */
    more?(): Promise<readonly string[]>;
    /** Once the files beside the changed ones are read, before any import is followed. */
    settle?(): Promise<void>;
    /** The files a changed file imports, one answer per import: `first` gives the first of some candidates that exists, asking for them in order. */
    imports(f: Facts, first: (candidates: readonly string[]) => Promise<string | null>): Promise<string | null>[];
    /** Every reference in its files that names a unit, files in reading order; `exists`, whether a path is there as far as the reads went (undefined when never asked). */
    link(files: readonly Facts[], pr: PrRef, changed: ReadonlySet<string>, exists: (path: string) => boolean | undefined): Ref[];
};
