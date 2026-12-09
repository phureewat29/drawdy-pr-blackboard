# Changelog

## 1.6.0

- Big PRs fit: a board holds 100 cards instead of 32, and PR Blackboard
  reads up to 1,000 changed code files and 1,000 test files instead of 40
  each, so far fewer cards go without lines.
- A private PR reads only what your GitHub token has left this hour, keeping
  20 requests back, so a big PR no longer uses up the token partway through.
  The loading view says when that left files unread.
- PRs you opened before are read again once, so they get the new limits.
- A Rust impl whose type names `Self`, and a PR with thousands of changed
  declarations, no longer stop the open with an error.
- The Bun example is now bun#47106, a 1,821-line change, in place of
  bun#34519.

## 1.5.0

- One View file replaces Read all and View full file. It shows the whole
  file at the PR's latest commit with the PR's changes inline, each deleted
  line where it stood, the way GitHub shows an expanded diff. A file it can't
  show whole falls back to the card's own diff and says why.
- View file opens full screen: the camera brings the pane's top under the
  toolbar, and the pane runs to the bottom of the screen.
- A card's file sits on its own line under the card's name, and the file's
  name always shows, however long the path.
- When two cards have the same name, each adds the name of the code it sits
  in, such as `Primary.play()` and `Loading.play()`, in every language PR
  Blackboard reads.
- A file's cards sit together where the calls allow. A card outside every
  call chain goes under a chain made only of its file's code, and the bottom
  row goes file by file. When all of a file's cards sit together, a thin
  frame holds them under the file's path.

## 1.4.1

- With a fine-grained token, the start view lists an organization's private
  repositories too, not only public ones. A repository GitHub has disabled is
  left out.
- Paste a link to any page of a repository, or its clone address, into the
  field to open it. A repository in your list opens under its name on GitHub,
  whatever case you typed.
- Cards fill their frame again under Drawdy's new drag bar: the last row,
  usually View full file, shows, and Read all and View full file open from
  the row you click. On boards pinned before, clicks find the right row too.
- After Click to interact, a card hands the pointer back to the board, so its
  rows keep working.
- The manifest lists the only places PR Blackboard connects to: GitHub's
  API, GitHub's raw files and jsDelivr. Drawdy shows them when you install
  and blocks any other request.

## 1.4.0

- Open PRs from private repositories with a fine-grained, read-only GitHub
  token, kept encrypted in Drawdy's key store.
- With a token saved, the start view lists the repositories it can read,
  each with its number of open PRs. A repository lists its open PRs, newest
  first, then its closed and merged ones.
- PHP: a variable a closure takes from around an arrow function keeps its
  own type, so its calls link to the right method.
- A new icon.

## 1.3.2

- Cards and Read all follow each reader's Drawdy theme and switch with it.
  Safari follows the macOS appearance. Rebuild a board pinned before 1.3.2
  to make it follow.

## 1.3.1

- Next starts at the overview, then the description, then the first card.

## 1.3.0

- Lines for C and Kotlin, and for the code of Vue and Svelte components.
- View full file opens a card's whole file beside it.

## 1.2.1

- Every request goes through one function, to GitHub and jsDelivr only.

## 1.2.0

- Lines for C#, PHP, Elixir and Clojure.
- Cards for Kotlin, C, C++, Scala and Haskell.

## 1.1.0

- Clear takes a PR's cards and lines off the board.

## 1.0.0

- First release: any public GitHub PR as one board, a card for each changed
  function, labelled lines from each call to the code it reaches, and a step
  through the change card by card.
- Lines for TypeScript, JavaScript, Python, Go, Rust and Java.
