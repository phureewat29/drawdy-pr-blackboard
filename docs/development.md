# PR Blackboard: developer guide

How to run, change and publish PR Blackboard. What it does is in the
[README](../README.md); how the board and the panel behave, in
[flow-spec.md](flow-spec.md); how to add a language, in
[languages.md](languages.md).

## Run it locally

1. `npm install`, then `npm run dev`.
2. On drawdy.io, open a **local** board, press `⌘K`, run **Add extension dev
   server** and enter `localhost:5173`.
3. Click the PR Blackboard button on the right edge, allow the permissions,
   and open `github.com/honojs/hono/pull/5513`.

Drawdy reloads the extension on every save and closes its panel; click the
button again.

## Scripts

```bash
npm test               # Jest
npm run typecheck
npm run check          # the marketplace build, size and smoke test
npm run build          # dist/a-pr-blackboard.drawdyx
npm run preview        # serve the marketplace build on :5174
npm run preview:board  # render boards and panel states to PNG (needs Google Chrome)
npm run worker         # bundle the parser worker and the panel into src/worker/script.ts and src/webview/script.ts
npm run vendor         # bundle es-toolkit and zod into src/vendor/
npm run icon -- <512px.png> <256px.png> <64px.png>
```

`check`, `preview`, `preview:board`, `worker`, `vendor` and `icon` run the
maintainer's scripts in `scripts/`, which is kept out of the repo.

## How it works

```
drawdy.io
├── driver (src/index.ts, src/driver/): fetches the PR, pins the board,
│   follows the reader
│   └── parser worker (src/worker/): reads, parses and links the files,
│       builds the review and plans the board
├── panel (src/webview/): start view, a repository's PRs, the token, loading
│   steps, the current card
└── board: code cards and the labelled strings between them
```

Opening a PR runs one pipeline of pure functions in `src/lib/`:

1. **Fetch** (`lib/github/`): the PR, then its file list, 100 a page.
2. **Read** (`lib/pipeline/sources.ts`): the changed files and what each
   linker needs beside them, at the head commit.
3. **Parse** (`lib/engine/syntax.ts`): tree-sitter, with the grammars each
   language pack pins. `driver/parser/grammars.ts` downloads them from
   jsDelivr, checks each against its SHA-256 and keeps it in kv-storage.
4. **Link** (`lib/pipeline/linking.ts`): each language's linker.
5. **Review** (`lib/board/review.ts`): the cards and their links.
6. **Plan** (`lib/board/layout.ts`, `card.ts`): places, strings, labels and
   colours.
7. **Pin** (`driver/board/pinning.ts`): one add call, so one undo removes the
   board.

Steps 2 to 6 run in a parser worker of PR Blackboard's own, so a big PR
stalls no other extension on Drawdy's shared driver worker. The marketplace
bundles `src/index.ts` alone, so the worker's code reaches the driver as
text in `src/worker/script.ts`, which it starts from a `blob:` URL. The
worker makes no request: it asks the driver for each file. Run
`npm run worker` after changing `src/lib/`, `src/vendor/` or `src/webview/`;
the dev server does it on save. `npm run check` fails when either script is
behind its sources, and a test does for the panel's.

## GitHub access

| Module | Does |
|---|---|
| `driver/host/network.ts` | `fetchGithubOrJsdelivr`, the one function that reaches the network; it refuses any URL outside `api.github.com`, `raw.githubusercontent.com` and `cdn.jsdelivr.net/npm/` |
| `lib/github/github.ts` | Every GitHub request: the PR, its files, file contents, and the GraphQL lists |
| `driver/github/access.ts` | The reader's token, kept in Drawdy's secure key store (`driver/host/key-store.ts`) |
| `driver/github/repos.ts` | The token's repositories and a repository's PRs (`repo-list.ts`, `repo-prs.ts`, `lib/github/pr-order.ts`) |
| `driver/github/quota.ts` | GitHub's hourly count, read off each REST answer; GraphQL has a limit of its own |

- A private PR's files come from the API's contents endpoint, one request
  each, since raw.githubusercontent.com refuses a token. They are read from
  the base repository, which keeps the PR's commits under
  `refs/pull/N/head`: the reader's token covers it where it may not cover
  the author's private fork. A file GitHub refuses (403, or the rate limit)
  fails the open at once.
- The token needs Pull requests: Read-only for a PR, its files and the
  lists, and Contents: Read-only for file contents; `GET /user`, which checks
  a token before it is saved, needs none. The token view's template link
  asks for those two, and GitHub adds Metadata. Only fine-grained tokens
  save: a classic one can't be read-only for private repositories.
- The key store answers over the network and asks for its permission on
  first use, so the token is read only once this device's note
  (`github-token-owner` in kv-storage, the owner's login) says one was
  saved. Drawdy can't be asked a permission's state without prompting, so a
  denied store is known only after a read.
- A token GitHub refuses (401) is dropped for the session and the request
  goes again without it, so public PRs keep opening.

## The panel's code

`driver/panel/screens.ts` is the one place the panel's screens change;
`driver/messages.ts` acts on each message from the panel, and
`shared/protocol.ts` types both ways. The panel (`src/webview/`) draws each
view anew and patches it onto the page (`dom.ts`), so focus, scroll and a
turning mark survive a new view. A control's `data-act` names what it does
(`actions.ts`). The panel's own state, such as what the reader typed or
which question is open, sits beside the view in `ui.ts`. Each screen is one
module (`start.ts`, `repo.ts`, `token.ts`, `loading.ts`, `reading.ts`) built
from shared parts (`controls.ts`, `field.ts`, `lists.ts`, `notices.ts`,
`pr.ts`). `npm run worker` bundles it from `main.ts` into `script.ts`, which
`page.ts` inlines with the examples as data. It reads a typed link with
`lib/github/pr-ref.ts`, which keeps the GitHub client and zod out of its
bundle, and it carries no Markdown parser: the driver sends the description
as HTML and titles as segments.

## Code map

`src/lib/` is the pure core, `src/driver/` talks to Drawdy, `src/worker/` runs
the parser, `src/webview/` is the panel, and `src/shared/` holds only the
driver ⇄ panel protocol. In `src/lib/` and `src/driver/`, each folder imports
only itself and the folders before it in this order:

- `lib/`: core, github, engine, langs, registry, render, board, pipeline.
- `driver/`: report, host, parser, github, board, panel, tasks, then the
  files at its root, which wire the rest together.

`src/test/architecture.test.ts` holds that order, and what each bundle may
carry.

**Style.** Functional TypeScript: a pure core in `src/lib/`, factories and
closures instead of classes, es-toolkit for collection and function helpers,
and zod wherever data crosses a trust boundary (GitHub, storage, the panel's
messages, element marks). The marketplace builds from the repository with no
`node_modules` and allows no bare import but `@drawdy/driver-protocol`, so
`marked`, `web-tree-sitter`, es-toolkit and zod are vendored in `src/vendor/`;
each file's header says how it was made. Relative imports keep their `.ts`
extension, so Node 24 runs the scripts and tests without a build step.

`readAllScript` reaches its page as text (`.toString()`), so it uses nothing
from outside its own body. The panel is bundled instead, so its modules
import as any others do.

## Drawdy host limits

What the Driver Protocol (1.6) and the host don't allow, how PR Blackboard
works around it, and the host change that would lift it.

| Limit | So PR Blackboard | Lifted by |
|---|---|---|
| Drawdy keeps every component's iframe loaded, on screen or not, and Chrome stopped drawing card frames between 200 and 250 on one page (Chrome 158): past that, the process holding them crashes and the cards show grey, on every load | Pins at most 100 cards a board, so two full boards fit on one canvas | Loading only the components near the view |
| A driver can't register an element type; a `component` (a DOM schema, which may hold an iframe) is saved, synced and follows pan and zoom | Draws cards as components | |
| A component's iframe can't message its driver; clicks reach the driver as `scene:click` with canvas coordinates | Keeps cards inert, on a fixed row grid | Messages between a component's iframe and its driver: line clicks, folding and hover inside a card |
| Drawdy tops every board iframe with a 28 px drag bar inside its frame, and gives it the pointer after Click to interact | Lifts each card's frame by the bar, which the card's box clips, and has the card post `drawdy:iframe-escape` when it gets focus; marks such cards `lifted`, and reads clicks on older cards 28 px lower | A schema flag for an iframe that never takes the pointer |
| GraphQL's `viewer.repositories` leaves out an organization's private repositories for a fine-grained token | Lists repositories from REST's `/user/repos`, and asks GraphQL only for their open counts | |
| `update-drawdy-elements` can't set a component's `schema` | Never updates a card in place | `schema` in `update-drawdy-elements`: fold a card in one undo step |
| `update-drawdy-elements` can't set an arrow's points or bends, and a drag moves only a string's bound ends | Puts labels by an inner bend; a card dragged far kinks its strings | Setting `points` in the drag's own undo step |
| Arrows have no label | Draws a label as a text element by a bend | A label of an arrow's own |
| Components sit above canvas content | Ends strings at card edges and routes none behind a card | |
| Components don't export | Exports a board without its cards | An export fallback for components |
| `query-combined-rect` grows the first rect by only the top-left corner of each other component | Unions `element-rects` itself for the overview | A union of whole rects |
| WebKit answers `prefers-color-scheme` in an iframe from the system's appearance, not the frame's `color-scheme` | Shows Safari readers macOS's theme on cards when Drawdy's differs | A `{ type: "drawdy:theme", theme }` message to component iframes on load and on a change, or a `data-drawdy-theme` attribute on the srcDoc root |
| Driver iframes are sandboxed with no popups or forms, and no command opens a URL | Opens no link from a card or the panel, uses no `<form>`, and offers links to copy | A command to open a URL |
| No signal says whether a driver's panel is open | Keeps the camera and the View file pane clear of the panel's strip even while it is closed | A panel visibility event |
| A floating element sits in screen space above Drawdy's chrome, and an update sends it whole | Places the View file pane again, page and all, on every camera move, inside a clip box | A styles-only update, or floating elements in board space or under the chrome |
| Drawdy grants declared permissions at install, and asks for scene access only while it is unanswered | Subscribes to the board at start, so the board works without the panel | |

## Limits

- 100 cards per board, the PR card and context cards included (`LIMITS`):
  see the host limits above.
- Up to 1,000 changed code and 1,000 test files read per PR, each under
  400,000 characters, and 1,000 more files for what linkers ask (`READ`).
- A private PR's reads take what the token has left this hour, less 20
  requests: the changed files half of it, code first, and once the rest is
  spent no imported file is taken. Lookups under way still finish.
- GitHub lists 3,000 of a PR's files at most.
- The bundle stays under 1.25 MB, built unminified as the marketplace
  builds it, and a full board's add payload under 8 MiB, where Drawdy takes
  32 MiB in one message (`npm run check`).
- The listing icon stays under 256 KB, Drawdy's limit.

## Publishing

1. `npm run check`, then push.
2. `drawdy login`, `drawdy submit`; follow it with `drawdy submissions`.

Drawdy's static scan flags each bundle line that matches one of eight
patterns, such as `fetch(`, `eval(` and `new Function(`. PR Blackboard's
bundle has one: `fetchGithubOrJsdelivr`, the network function. `npm run
check` runs the same scan and fails on any other flag.

`manifest.json`'s `network` lists the prefixes that function allows (a test
keeps the two equal). Drawdy holds the extension to them through its
sandbox's Content-Security-Policy, and the review shows the `fetch` flag as
declared instead of as a warning.

## The icon

`npm run icon -- <512px.png> <256px.png> <64px.png>` writes the 512 px master
to `.github/assets/icon.png`, the 256 px copy the marketplace lists to
`.github/assets/icon-256.png`, and the button's 64 px copy into
`src/driver/app-icon.ts`.
