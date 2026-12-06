# PR Blackboard: developer guide

How to run, change and publish PR Blackboard. For what it does, see the
[README](../README.md); for the full spec, [flow-spec.md](flow-spec.md); to
add a language, [languages.md](languages.md).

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
npm run preview:board  # render a board to PNG (needs Google Chrome)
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
└── board: code cards and the labelled lines between them
```

Opening a PR runs one pipeline of pure functions in `src/lib/`:

1. **Fetch** (`lib/github/`): the PR and its file list from `api.github.com`,
   with the reader's token when they saved one (`driver/github/access.ts`).
   That's 2 requests, plus 1 for every 100 files past the first 100; GitHub
   lists 3,000 files at most.
2. **Read** (`lib/pipeline/sources.ts`): files at the head commit from
   `raw.githubusercontent.com`, which costs no API quota. That host refuses
   a request carrying a token, so a private repository's files come from
   the API's contents endpoint instead, one request each, in the base repo:
   it keeps the PR's commits under `refs/pull/N/head`, and the reader's
   token covers it where it may not cover the author's private fork. Up to
   40 code and 40 test files, each under 400,000 characters, plus what each
   language's linker needs: imports, `tsconfig.json`, `go.mod`,
   `composer.json`, `mix.exs`, MSBuild files and supertypes.
3. **Parse** (`lib/engine/syntax.ts`): tree-sitter. Each language pack in
   `lib/langs/` pins its grammars; they come from jsDelivr at those versions,
   are checked against their SHA-256 (`driver/parser/grammars.ts`) and are
   kept in kv-storage.
4. **Link** (`lib/pipeline/linking.ts`): each language's linker. JavaScript
   and TypeScript have their own (`lib/langs/javascript/`); Python, Go, Rust,
   Java, C#, PHP, Elixir, Clojure, C and Kotlin plug a rule table into the
   shared one (`lib/engine/rule-table.ts`, `rule-resolution.ts`), with a
   resolver of their own where the language needs one. A line is drawn only
   when exactly one target is proven; anything unsure draws nothing.
5. **Review** (`lib/board/review.ts`): a card per changed function, links
   labelled `calls`, `uses`, `imports`, `tests` or `context`, and at most 32
   cards per board, the PR card included. What's left off is counted on the
   PR card.
6. **Plan** (`lib/board/layout.ts` and `card.ts`): columns left to right
   from callers to callees, then curved lines routed around the cards,
   labelled and coloured.
7. **Pin** (`driver/board/pinning.ts`): one add call, so one undo removes
   the board.

Steps 2 to 6 run in the parser worker, so a big PR doesn't stall Drawdy.
Its code reaches the driver as text in `src/worker/script.ts`: run
`npm run worker` after changing `src/lib/` or `src/vendor/` (the dev server
does it on save). `npm run check` fails when the script is behind.

### The GitHub token

`driver/github/access.ts` keeps the reader's token in Drawdy's secure key
store (`driver/host/key-store.ts`; `secure-key-store`, key `github-token`): in their Drawdy account,
encrypted at rest, where other extensions can't read it. Drawdy asks for that store's
permission on first use and answers over the network, so PR Blackboard
reads it for a GitHub request only once this device's kv-storage note
(`github-token-owner`, the token owner's login, not a secret) says a token
was saved. The token view reads it each time it opens, so it finds a token
saved on another device: GitHub shows a token only once. A reader who never
opens the token view is never asked.

- Saving takes fine-grained tokens only (`github_pat_`). A classic token
  (`ghp_`) can't be read-only for private repositories, so it is refused
  before anything is sent. The
  extension calls `/user` (no permission), a PR and its files, and the
  lists of repositories and PRs (Pull requests: Read-only), and file
  contents (Contents: Read-only): the panel's template link asks for those
  two, and GitHub adds Metadata.
- Saving checks the token with GitHub (`GET /user`) first, then notes whose
  it is.
- When GitHub refuses the token (401), the request goes again without it,
  so public PRs keep opening, and the panel offers Replace token. A PR
  that fails for want of the refused token drops Try again: the token
  isn't sent again this session, so only a new one helps.
- Signed out of Drawdy, the store answers nothing; the token view asks the
  reader to sign in, and Check again reads the store again. A Deny of the
  store's permission is the `denied` state: the view says where to turn it
  back on, with Check again. Drawdy can't be asked a permission's state
  without prompting, so `denied` is known only after a read.
- Signed out or denied with a token noted on this device, a failed open
  says to sign in or turn the store on, not to add a token.
- A private file read that GitHub refuses (403, or the rate limit) fails
  the open at the files step at once. The worker's reads carry their
  open's id, and the driver answers that open's later reads without asking
  GitHub.
- The token never reaches the panel, which only sees its state and owner.
- A token saved after a failed open opens that PR again, and so does one
  the token view finds that this device didn't know.
- With a token saved, the start view lists the repositories it can read in
  place of the examples (`driver/github/repos.ts`), most recently pushed first,
  each with its number of open PRs: one GraphQL request for every 100.
  A repository's view lists its open PRs by opening time, newest first,
  then its closed and merged PRs by closing time: one request for the
  first 50 of each group, then one for each Show more. GitHub can't order
  PRs by closing time, so closed ones come by update time, and
  `lib/github/pr-order.ts` shows a row only once no PR still unread can come
  before it. With fewer than 20 to show, the driver reads up to two more
  pages itself, then waits for Show more. GraphQL has its own limit, so
  `driver/github/quota.ts` leaves its answers out of the hourly count.
- A list stays fresh for a minute, and is read again when its screen comes
  back after that, its rows on screen until the answer comes. A read, or a
  Show more, that fails keeps them, and a line over them says why until the
  reader's next action; Show more can go again at once. Only a change of
  token drops them: another token may see other repositories. An answer to
  a request that a newer one, or a change of token, replaced is dropped. A token without Pull requests access lists
  its repositories without counts, under a notice saying how to fix it.

### The panel's screens

Start, a repository, the token, then loading and reading a PR
(`driver/panel/screens.ts`, the one place their state changes; each panel
message's action is in `driver/messages.ts`). Back goes to each screen's parent: a repository's to
the start view, the token's to where it was opened, and a PR's to the
repository it was opened from, else the start view. Back while a PR loads
cancels the open between its steps (`driver/tasks/opener.ts`), so nothing is pinned;
when it comes while the add runs, what the add placed comes off once it
lands. Clear goes back as Back does. A token saved with no failed open waiting
lands on the start view, its repositories loading.

The panel (`src/webview/`) draws each view the driver sends anew and patches
it onto the page (`dom.ts`), so focus, scroll and a turning mark survive a
new view; a control's `data-act` names what it does (`actions.ts`). The panel's
own state, such as what the reader typed or which confirm is open, sits
beside the view in `ui.ts`; each screen is one module (`start.ts`,
`repo.ts`, `token.ts`, `loading.ts`, `reading.ts`) built from shared parts
(`controls.ts`, `field.ts`, `lists.ts`, `notices.ts`, `pr.ts`).
`npm run worker` bundles it from `main.ts` into `src/webview/script.ts`,
which the panel's page inlines with the examples as data
(`webview/page.ts`), so the panel carries no Markdown parser. It
reads a typed link with `lib/github/pr-ref.ts`, which keeps the GitHub client and
zod out of it. A view's `error` says where it shows: under the field for a
bad link, over a list whose read again or Show more failed, or on the
reading view's strip, with the token button when a token would fix it. A
test and `npm run check` fail when the script is behind its sources.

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
messages, element marks). The marketplace allows no runtime npm imports
except `@drawdy/driver-protocol`, so `marked`, `web-tree-sitter`, es-toolkit
and zod are vendored. `npm run vendor` bundles and minifies them from the
installed packages: es-toolkit, whose unused functions drop out of the
bundle, and exactly the zod builders `src` calls. Their types come from the
packages. Relative imports keep their `.ts` extension, so Node 24
runs the scripts and tests without a build step.

`readAllScript` reaches its page as text (`.toString()`), so it uses nothing
from outside its own body. The panel is bundled instead, so its modules
import as any others do.

## Limits

- 32 cards per board; up to 40 code and 40 test files read per PR.
- GitHub allows 60 API requests an hour without a token, 5,000 with one.
- The bundle must stay under 1.25 MB (`npm run check`).
- C++, Scala and Haskell get a parsed card per declaration; Ruby, Swift
  and others get cards from line patterns. None of them draws lines until
  its pack has a proven linker.
- Deleted functions get no card: only head files are read.
- Moving a card keeps its lines' bend points (DDP 1.6 can't move them).

## Publishing

1. `npm run check`, then push.
2. `drawdy login`, `drawdy submit`; follow it with `drawdy submissions`.

Drawdy's static scan flags each bundle line that matches one of eight
patterns, such as `fetch(`, `eval(` and `new Function(`. PR Blackboard's
bundle has one: `fetchGithubOrJsdelivr` in `src/driver/host/network.ts`, which
makes every request and refuses any URL outside `api.github.com`,
`raw.githubusercontent.com` and `cdn.jsdelivr.net/npm/`. `npm run check`
runs the same scan and fails on any other flag.

## The icon

`npm run icon -- <512px.png> <256px.png> <64px.png>` writes the 512 px master
to `.github/assets/icon.png`, the 256 px copy the marketplace lists to
`.github/assets/icon-256.png` (Drawdy refuses a listing icon over 256 KB),
and the button's 64 px copy into `src/driver/app-icon.ts`.
