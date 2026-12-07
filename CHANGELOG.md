# Changelog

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
