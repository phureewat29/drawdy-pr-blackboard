# PR Blackboard

**Read any PR as one board.**

PRs come in faster every month, and they keep getting bigger. A coding
agent can open a thousand-line PR in a few minutes, and someone on the team
still has to read it.

PR Blackboard pins a GitHub PR to your Drawdy board. Each changed function
becomes a card. Labelled lines run from every call to the function it
reaches, and from every test to the code it covers. The board reads left to
right, from where the change starts to the code it calls, so you can walk
through a big PR one card at a time.

<p align="center"><img src="https://raw.githubusercontent.com/phureewat29/drawdy-pr-blackboard/main/.github/assets/demo.gif" width="480" alt="elysiajs/elysia#1734 on the board: step through it card by card, follow its calls from the panel, then paste the PR link and watch the board build" /></p>

## Why a board

GitHub lists a PR's files from A to Z, and the reviewer rebuilds the call
order in their head. PR Blackboard draws it for you.

- **Calls you can follow.** A line runs from each call to the exact
  function it reaches, in whatever file it lives.
- **Callers included.** Code that didn't change but calls into the change
  gets a card too.
- **Tests next to the code.** Each test sits under the code it tests.
- **Big PRs too.** Excalidraw's 2,611-line PR (#12237, one of the examples)
  opens as one board you can step through.

## How it works

![1. Paste a PR link, or pick an example. 2. PR Blackboard reads the changed files and links the code. 3. Follow the lines, step by step.](https://raw.githubusercontent.com/phureewat29/drawdy-pr-blackboard/main/.github/assets/how-it-works.png)

## Made for

- **Getting through the review queue**: see the shape of each PR in a few
  minutes, then read the lines that matter.
- **PRs from coding agents**: see what the agent touched and how the pieces
  connect before you approve it.
- **Learning a new codebase**: open a recent PR and watch a real change move
  through the project.
- **Walking your team through a change**: step through the board card by
  card on a shared screen, and add sticky notes as you talk.

## What's on the board

- **The PR card**: the title, the author, what changed, and the whole
  description, rendered the way GitHub shows it.
- **Change cards**: each changed function with its changes, and every call
  to another card marked `→`. The file's name shows under the card's name.
  When two cards have the same name, each adds the name of the code it sits
  in, such as `Primary.play()` and `Loading.play()`.
- **View file**, at the foot of a card, opens the whole file beside it as it
  stands at the PR's latest commit, with the PR's changes inline, the way
  GitHub shows an expanded diff. Drag it anywhere; it pans and zooms with the
  board.
- **Files**: a file's cards sit together where the calls allow. When all of
  them do, a thin frame holds them under the file's path.
- **Lines**: **calls**, **uses**, **tests** and **imports**. Lines that cross
  or run close get different colours, so you can follow one across the
  board. PR Blackboard draws a line only when it can tell exactly where a
  call goes. It never guesses from a name.

## Stepping through

- **›** and **‹**, or the arrow keys, step through the board: the overview,
  the description, then the code in board order. The camera follows.
- For each card, the panel lists what calls it, what it calls and what
  tests it. Each name takes its line's colour; click one to go there.
- **Overview** shows the whole board. **Description** goes to the PR card.
  **Back** goes to the repository you opened the PR from, or to the start
  view, and your board stays. **Rebuild** reads the PR again after new
  commits.
- **Clear** takes the PR's cards and lines off the board and goes back. It
  asks first, your own notes stay, and undo brings the board back.

Lines are drawn for **JavaScript, TypeScript, Python, Go, Rust, Java, C#,
PHP, Elixir, Clojure, C and Kotlin**, and for the code of **Vue and
Svelte** components. **C++, Scala and Haskell** are parsed too: a card for
each changed function or class, no lines yet. PRs in other languages get a
card for every change.

## Try it in 30 seconds

1. Click the **PR Blackboard** button on the right edge of the board: the
   stack of cards.
2. Paste a link like `github.com/elysiajs/elysia/pull/1734`, or pick one of
   13 examples from Elysia, Hono, Vite, Node.js, Svelte, Bun, Prometheus,
   CPython and more. Once you add a GitHub token, the list shows the
   repositories it can read instead, each with its number of open PRs.
   Pick one to see its open PRs, newest first, then its closed and merged
   ones, most recently closed first.
3. Press **›** and follow the lines.

## Good to know

- Public PRs on GitHub open with no account or sign-in.
- **Back** while a PR loads stops the open, and nothing is pinned.
- Private PRs open once you add a GitHub token: see [GitHub token](#github-token).
- GitHub allows 60 requests an hour without a token, 5,000 with one.
  Opening a PR uses 2, and a very big one more: Bun's 2,188-file rewrite
  takes 23. A public PR's files cost none of them; a private PR's cost one
  each. Your list of repositories costs one a page of 100, two while more
  pages follow. Its open PR counts and each repository's PRs count against
  GitHub's separate GraphQL limit.
- Cards hold the code they show, so anyone who can open a board can read a
  private PR's cards. The panel and the PR card say so.
- The first PR in a language downloads that language's parser, once: 81 KB
  for the engine, then 17 KB (Clojure) to 392 KB (Scala). It stays on your
  device after that.
- PR Blackboard only reads. It never approves, comments on or changes
  anything on GitHub.
- Links inside the description can't be opened from the board yet.

## GitHub token

PR Blackboard only reads PRs. Its token needs read access to the
repositories you review, and nothing else. In the panel, **Add a GitHub
token** at the foot of the start view shows these steps, and **Guide**
there has the full version.

1. Open GitHub's form for a fine-grained token, with the name and
   permissions filled in:
   `github.com/settings/personal-access-tokens/new?name=PR+Blackboard&contents=read&pull_requests=read`
   To find it yourself: Settings › Developer settings › Personal access
   tokens › Fine-grained tokens › Generate new token.
2. **Expiration:** 30 days or less.
3. **Resource owner:** your account, or the organization that owns the
   repositories.
4. **Repository access:** Only select repositories. Pick the ones you
   review.
5. **Permissions:** only Contents, Pull requests and Metadata, each
   Read-only. The link sets the first two, and GitHub adds the last one.
6. **Generate token**, copy it, and paste it in the panel. GitHub shows it
   only once.

- A token covers one resource owner, and PR Blackboard keeps one token.
- If the organization uses SSO, sign in with SSO on GitHub before you
  create the token.
- Some organizations must approve a token first. Until they do, it reads
  public repositories only.
- PR Blackboard accepts fine-grained tokens only. Classic tokens can't be
  read-only for private repositories.

### How your token is kept

PR Blackboard never stores the token itself. It hands it to Drawdy's key
store, which keeps it for you on Drawdy's server.

- **Encrypted at rest.** The key store encrypts each token with
  AES-256-GCM before it writes it, with a fresh random nonce every time,
  and keeps only the encrypted copy. It decrypts the token only to answer
  the extension that saved it.
- **Yours, and PR Blackboard's alone.** A stored token belongs to your
  signed-in Drawdy account and to the extension that saved it. Drawdy
  stamps each extension's own id on every request it makes, so another
  extension can't ask for PR Blackboard's token, and another account
  can't see yours. Signed out, the store gives nothing.
- **Asked first.** The key store is a permission of its own. Drawdy asks
  you before PR Blackboard first uses it, and you can turn it off again
  in Drawdy's extension settings.
- **Kept out of logs.** Drawdy blanks key store requests and answers in
  its extension debug log.
- **Checked, then read only when needed.** PR Blackboard checks a new
  token with GitHub (`GET /user`) before it saves it, and refuses a classic
  token before sending anything. Afterwards it reads the token from the
  store only for a GitHub request, and only once this device holds a note
  that one was saved: the token owner's login, never the token.
- **Sent to GitHub only.** The token goes to `api.github.com` and nowhere
  else. The panel never sees it, only whether one is saved and whose it is.
- **Yours to remove.** Remove it from the panel, or from Extensions › Keys
  in Drawdy. It keeps working on GitHub until you delete it there too.

## Permissions

- **Board**: to pin cards and lines, and to find the boards it pinned
  before.
- **Interface**: to show its panel, its button and the View file pane.
- **Storage**: to keep the PRs you open and the language parsers on your
  device.
- **Key store**: to keep your GitHub token in your Drawdy account. Drawdy
  asks the first time you open GitHub token in the panel.

## Privacy

PR Blackboard reads the PR and its files from GitHub and downloads the
language parsers from jsDelivr. With a token saved, it also asks GitHub for
the repositories the token can read and their PRs. Each parser must match a
pinned SHA-256 hash before it runs. Apart from those requests it sends
nothing, and it has no account or tracking. Its manifest declares those
three places, and Drawdy blocks any request to anywhere else.

Your GitHub token is encrypted in Drawdy's key store and goes to
`api.github.com` only: see [How your token is kept](#how-your-token-is-kept).

## License

MIT licensed.
