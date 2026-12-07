# Languages

PR Blackboard reads every language through a language pack: a folder in
`src/lib/langs/`. The core (reading, the review, layout, cards, the driver)
knows no language. It reads them through two lists and one contract,
`src/lib/engine/pack.ts`.

| Language | Pack | Cards | Lines |
|---|---|---|---|
| TypeScript, JavaScript | `javascript/` | parsed | own linker |
| Vue, Svelte components | `javascript/` | script blocks parsed | own linker |
| Python | `python/` | parsed | rule table |
| Go | `go/` | parsed | rule table |
| Rust | `rust/` | parsed | rule table |
| Java | `java/` | parsed | rule table, own resolver |
| C# | `csharp/` | parsed | rule table, own resolver |
| PHP | `php/` | parsed | rule table, own resolver |
| Elixir | `elixir/` | parsed | rule table, own resolver |
| Clojure, ClojureScript | `clojure/` | parsed | rule table, own resolver |
| C | `c/` | parsed | rule table, own resolver; headers are C++'s files |
| Kotlin | `kotlin/` | parsed | rule table, own resolver |
| C++, Scala, Haskell | `cpp/`, `scala/`, `haskell/` | parsed | none: units only |
| Swift, Ruby | `swift/`, `ruby/` | line patterns | none |
| CSS, HTML, JSON, YAML, TOML, Markdown, shell, SQL | `formats/` | whole files | none |

## The contract

A pack has two parts.

**The pack**, `index.ts`, exports a `LanguagePack`: plain data that both the
driver and the parser worker read.

| Field | What it says | Read by |
|---|---|---|
| `id` | A short, stable code that reviews store: `py`, `rs` | everything |
| `name` | What the reader is told: "Downloading the Python parser" | `driver/parser/grammars.ts` |
| `extensions`, `names`, `fences` | Which files are this language, and which Markdown fences | `registry/language.ts` |
| `grammars` | Each tree-sitter grammar: its name, the extensions it parses, its pin (npm package, version, file, SHA-256), and whether its cards name methods with their type | `registry/language.ts`, `driver/parser/grammars.ts`, `board/card/` |
| `highlight` | Keywords, the line comment, block comments, the characters that open a string; `false` for plain text | `render/highlight.ts` |
| `lines` | Line patterns that find declarations where no parser reads the file, and comment lines | `registry/line-units.ts` |
| `tests`, `cases` | Test file names (`_test.go`), and test case names (`describe("…")`) | `registry/language.ts`, `board/test-cases.ts` |
| `naming` | How a card joins a member's type to its name: `Store.delete()`, `Request::new()` | `engine/naming.ts` |

**The linker**, `linker.ts`, exports a `Linker`: how the parser worker turns
the files into units and references. It comes in two kinds.

- A `RulesLinker` plugs a rule table into the shared linker
  (`engine/rule-table.ts`, `engine/rule-resolution.ts`): `units`, the
  grammar's `tags.scm`, whose `definition.*` captures are the declarations;
  `rules`, how the syntax reads; `resolver`, how names resolve; and the read
  hints, the files the read tier fetches beside a changed file
  (`configFiles`, `packageMarkers`, `isPackage`, `wants`). Every rule table
  links in one pass.
- An `OwnLinker` indexes and links its files itself, as JavaScript and
  TypeScript do. Its `session` hooks into set points of the read tier
  (`pipeline/sources.ts`).

Either kind may give `prepare` (a text repair for a grammar's gap),
`isImport`, `local` (its names never leave their file) and `blocks`: files of
another format whose code sits in blocks, which its grammars read with
everything outside the blocks blank, so cards and lines keep the file's own
lines. A file whose blocks it can't read cleanly gets line-pattern cards.

A language whose calls can't be proven yet gets a linker of units alone,
`unitsOnly` (`engine/units-only.ts`): a card per changed declaration and no
line. A declaration whose range the parser can't vouch for (in or right
before an ERROR node, or failing a check of the pack's own) is no unit, so
its lines go to its file's card. A unit may give its `end`, where its node
runs on over blank lines and comments (Scala's indented blocks), and its
`doc`, where its doc comments aren't its siblings in the tree (Haskell's
`-- |`).

**The two lists.** `registry/packs.ts` lists every pack (`PACKS`);
`pipeline/linkers.ts` lists every linker (`LINKERS`). A pack with no linker
gets cards from its line patterns and draws no lines. The lists are apart
because the driver bundles `PACKS`, and a linker would bring the parser into
it: `npm run check` fails when any file of a pack's folder but its
`index.ts` reaches the driver. So `index.ts` imports no parser code, and
everything else in the folder belongs to the parser worker.
`registry/packs.test.ts` fails when a pack with a grammar has no linker.

Packs share what is common through plain modules: `engine/c-like.ts` (the
C-like languages' keywords and line patterns) and `langs/formats/` (the file
kinds with no declarations). What applies to every file stays in the core:
test folders and suffixes, `//` and `/*` comment lines, lines that look like
imports, lockfiles and generated folders, and whether the parser's tree is
trusted.

## What each language links

Every linker links a name only when exactly one declaration is proven
([flow-spec.md](flow-spec.md) 3.2). The resolvers of C#
(`csharp/resolver.ts`), PHP (`php/program.ts`), Elixir
(`elixir/resolver.ts`), Clojure (`clojure/resolver.ts`), Kotlin
(`kotlin/program.ts`) and C (`c/resolver.ts`) say what they prove in their
headers. What no single file says follows.

### TypeScript and JavaScript

- **Cards:** module-level functions, classes, types, values and namespaces;
  class methods, accessors and function-valued fields; methods of
  module-level object literals; prototype and `module.exports` assignments.
  Overloads are one card, and a function nested in a function belongs to
  the outer one.
- **Reads:** the nearest `tsconfig.json` or `jsconfig.json` and its relative
  `extends`, for `baseUrl`, `paths` and the `.d.ts` files it names; then each
  changed file's direct imports, tried in TypeScript's order. Nothing past
  direct imports.
- **Links** through scopes, every import form and CommonJS exports, and
  members of a receiver whose shape is known: `this`, `super`, a class or
  namespace, an object literal, `new C()`, a written type, a prototype,
  `Object.assign`. A member set only on some paths names nothing.
- **The builtin rule**, the only guess: in `nodejs/node` and `oven-sh/bun`,
  an import of a Node built-in means the repository's own file for it, when
  the PR changes that file (`resolve/builtins.ts`).
- **Never:** an untyped parameter, a call's result, a global, a package, a
  member of anything unknown, or a site that may name either of two
  declarations.

### Vue and Svelte components

`javascript/components.ts` finds a `.vue` file's top-level `<script>` and
`<script setup>`, and a `.svelte` file's instance and module scripts, as
Vue's and Svelte's own parsers do, and parses them with the grammar their
tag names. A syntax error leaves the file to line-pattern cards. The
component is a card of its own, its file whole, standing for what its
default export names and for changes outside its functions, its template's
among them.

- `<script setup>` and the instance script see the other block's names and
  every import; the other block sees neither their declarations nor a name
  both declare (the file then gets line-pattern cards).
- Templates and markup draw nothing; nor do Vue's compiler macros
  (`defineProps` and the rest), Svelte's runes, or `this` in a Vue
  component's options. Svelte's `$store` reads the store its instance script
  names at the top level, unless a nearer name hides it.
- An import of `X.vue` or `X.svelte` names the component for its default
  export, and its outer block's exports by name.
- Lines go to the code that runs: a declaration file beside the code it
  describes (`x.d.ts` beside `x.js`, `X.vue.d.ts` beside a component, an
  ambient `declare module` that tsconfig `paths` also maps) never takes a
  line from it.

### Python

- **Cards:** classes, functions, module-level `X = …` and PEP 695 `type X`.
  An `@overload` group, and a property with its setter and deleter, are one
  card; a `@property` card drops the `()`.
- **Reads:** each changed file's imports by module (`a/b.py`, then
  `a/b/__init__.py`; a name imported from a package may be its submodule),
  then one hop more for a name a module read imports from elsewhere.
- **Roots.** An absolute import is found only under the roots Python
  searches: the importing file's package root (or its own folder outside a
  package), the repository's top, and the folders that hold a package of
  the files read (`src`, CPython's `Lib`). A standard-library name is never
  a repository file, and a module two roots hold names nothing: which one
  runs depends on how Python starts. A file that changes `sys.path`, or
  may, keeps only the absolute imports at module level above the first
  change (`python/sys-path.ts`).
- **Links:** names through scopes (a class body is seen only by the code
  right in it; annotations where Python evaluates them), star imports whose
  modules are all read, and members of `self`, `cls`, a class, a constructed
  value or a written annotation. Attributes come through the bases in C3
  order; with a base not read, only the class itself, its one base's order
  or its first base is sure.
- **Never:** a name bound twice in one scope (`if`/`else`, a `try` import and
  its fallback); a method hidden by an attribute of the same name; a
  subclass's method through a `Protocol` or abstract class, which links to
  its own, as pyright does; an untyped parameter or a call's unwritten
  result.

### Go

- **Cards:** functions, methods (`Server.Start()`, by receiver type) and
  types.
- **Reads:** the changed files and the `go.mod` above each. Another package
  is the files the board read in its folder under the module path that share
  one package clause: never `package main`, a `//go:build ignore` file or a
  folder under a nested `go.mod`.
- **Links:** `_test.go` names only from tests. A link goes into a file with a
  GOOS or GOARCH suffix or a `//go:build` line only when the source file's
  own build implies it (`go/build.ts`), so of twins only the one its build
  holds. A type's methods by receiver; a conversion `T(v)` uses the type.
- **Never:** a method promoted from an embedded type (the struct's own, in a
  file not read, would win); an interface's method or what a call through
  it reaches; a dot import.

### Rust

- **Cards:** structs, enums, unions, type aliases, traits, functions, inline
  modules and impl blocks (`impl Display for Request`); methods as
  `Request::new()`.
- **Links** only inside a file, and through `use super::*` in an inline
  module: a path into another file names nothing until the crate's `mod`
  tree is read, so a test in a file of its own isn't read. An inherent
  method wins over a trait's, and `x.f()` tries x's type by value, then `&`,
  then `&mut`, so an inherent `f` links only when no trait's `f`, the
  standard library's included, could answer first. A field read is never a
  method. Inside the standard expression macros only calls link, and none
  on a name the tokens bind.
- **Never:** a trait's method, or an implementation a call through one might
  reach; any other macro's tokens.

### Java

- **Cards:** classes, interfaces, enums, records, annotation types, methods,
  constructors and annotation elements at any depth, never inside a body:
  `class Parser`, `Parser.parse()`, `Parser()`. A constructor with no card
  links to its class's card.
- **Roots.** A file's package clause against its folders gives its source
  root. A test root sees `src/main/java` after its own; no other module's
  root, since the files don't say which modules a build puts beside it.
- **Reads** (`java/wants.ts`), round after round: single-type and static
  imports' files, names a file may use as types beside it, the java.lang
  names a header writes (to know its package holds none), and supertypes.
  Never a JDK package, or anything through an on-demand import.
- **Links** by the JLS: type names in its order, members declared or
  inherited under its access rules, and overloads as javac picks them. A
  JDK package's type is the JDK's (`java/jdk.ts`).
- **Unsure,** so no link: a type only an on-demand import gives; any member
  through a supertype not read, but the class's own members and calls with
  no argument; a class with a parse gap; a file that uses Lombok; any name a
  static on-demand import of a class not read may hide.
- **Never:** a lambda's parameter, a library method's result, an override
  chosen at run time, reflection.

### Kotlin

A source set is read from its path (`src/jvmTest/kotlin`, ktor's
`jvm/test`): main code never sees a test, common code never a platform's.
Kotlin draws no line where:

- a smart cast may change a receiver: `is`, `as`, `===`, or a call not
  proven free of a contract (an operator's, an infix function's or a
  property accessor's too);
- a lambda passed to a function not read may take one, or a receiver around
  may hold a member extension of the name;
- a supertype, or an `expect` class's `actual`, isn't read, or two overloads
  may both apply;
- a file of the package that tree-sitter misreads or can't parse, or a Java
  file, may declare the name;
- it is an operator, an infix call or a callable reference.

Out of reach: a file the board didn't read in a package it did read, where
an overload, an extension or a contract may hide, and library contracts it
doesn't know: kotlin.test's `assertIs` is the only one it takes to imply a
type.

### C and C++

C and C++ share one resolver (`c/resolver.ts`): a header (`.h`) is read by
C++'s grammar, which reads C headers better than C's does, so C's lines
need C++'s files. C++'s own files draw no line: its calls turn on
overloads, argument-dependent lookup and templates.

C's lines are as sure as the files a board reads: the build files above a
changed file, what they include, and the folders their links lead to. Out
of reach:

- flags and source lists from the command line, the environment or
  configure, and packages the build imports (`find_package`, pkg-config,
  Meson's `dependency()`, FetchContent even from the repository's own
  folders); a link variable no file read sets, named as a library list
  (`${FOO_LIBRARIES}`), counts as a package's;
- a variant only a build file nothing read names, a source list a subfolder
  hands up with `PARENT_SCOPE`, a chosen source the build copies into its
  build folder under the same name, or a variant no build file names
  (`io_w32.c` beside `io.c`);
- a macro an unlisted library's header makes of a name unlike the header's
  (`<foo/bar.h>` making `baz_open` a macro).

## Size

A pack's `index.ts` ships twice in the marketplace bundle, in the driver and
in the parser worker's script, so keep it to data. A linker ships once,
minified, in the worker's script: a few KB for units alone, 15 to 40 KB for
a rule table, about 100 KB for a resolver that carries a standard library's
names. A grammar's wasm file downloads apart, once. Check the bundle's room
with `npm run check` before adding a linker.

## Add a language

A language ships in two steps: cards first, lines once they are proven.

1. **Pack.** Add `src/lib/langs/<name>/index.ts` with its `id` (the usual
   extension), `name`, `extensions`, `fences`, `highlight`, `lines` and
   `tests` (model: `ruby/`), and its line in `PACKS`. Run `npm run worker`
   and `npm test`. This ships alone: the language's files get cards and
   colours, and no lines.

On a branch, until the last step:

2. **Grammar.** Find an npm package that ships a prebuilt wasm file for
   web-tree-sitter 0.27, often `tree-sitter-<name>`. Add it as an
   exact-version devDependency, and the grammar to the pack: `name`,
   `extensions`, `package`, `version`, `file`, `sha256` from
   `shasum -a 256 node_modules/<package>/<file>`, and `typedMethods` when its
   cards name methods with their type.
3. **Units.** Copy the package's `queries/tags.scm` unchanged into
   `linker.ts` as `units`. Where it has none, write a query whose
   `definition.<kind>` captures sit on the declarations, with a `@name`. With
   `unitsOnly` the language can ship here. Check the units' ranges against a
   compiler or the code's layout on real files first.
4. **Rules and read hints.** Write the rule table (`rules.ts`): scopes,
   bindings, identifiers, imports and card names. Then the resolver
   (`typing.ts`), how a module names files (`modules.ts`), what the read
   tier fetches beside a file, and which statements import (`isImport`).
   Start from the closest pack: `python/` (modules by path), `go/`
   (packages, `go.mod`), `rust/` (one file), `java/` (a resolver of its
   own). Add the linker's line to `LINKERS`: the tests and the gate need it.
5. **Unit tests.** Test each rule with a case that links and a case that
   must make no link: a local, an unknown receiver, an import not read, two
   declarations of one name, shadowing. Follow Python's, Go's and Rust's
   tests.
6. **Truth gate.** In the score gate, which lives outside this repository,
   add a group to `groups.ts` with its PRs (`truth/<group>/prs.json`, each
   with GitHub's saved answers), a frozen truth and a scorer in
   `scorers.ts`. Take truth from the language's own compiler or type checker
   where one runs (`java40`: javac's references, `scoreJava`), else check
   every link by hand (`typst`: a fixture, `scoreRust`). The group must show
   0 wrong lines, and its recall bar must hold.
7. **Review.** Have someone who didn't write the linker hunt for wrong
   lines: synthetic cases for every rule, and a whole-repository comparison
   with the compiler where one exists. Fix every wrong line, then gate
   again.
8. **Docs and ship.** Update the table above, the section on what the
   language links, the README's language list and the CHANGELOG. Run
   `npm run worker`, `npm test`, `npm run typecheck`, `npm run check` and
   the whole gate, then merge: lines are drawn from here on.
