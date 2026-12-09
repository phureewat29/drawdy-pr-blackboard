# PR Blackboard: the board and the panel

How the board, the panel and the reading flow behave, and why where the code
can't say. Values live in code: `LAYOUT` (`lib/board/layout/measures.ts`),
`CARD` (`lib/board/card/grid.ts`), `VIEW` (`lib/board/camera.ts`), `READ` and
`LIMITS` (`lib/board/limits.ts`). Worked examples are the fixtures in
`src/test/fixtures/`: hono#5513, and excalidraw#12237 as the stress case. The
code map and the limits are in [development.md](development.md); what each
language links, in [languages.md](languages.md).

A link joins two cards; the board draws it as a string, which the README
calls a line.

## 1. The product

- The reader opens a GitHub PR from the panel. PR Blackboard pins its board:
  a PR card with the whole description, one card per changed declaration,
  test file or loose file, and labelled strings between them.
- The board reads like a page: left to right, callers first, and top to
  bottom, each thread of the change with its tests under it, then the rest.
  Next and Previous follow that one order.
- The board works alone. With the panel closed, after a reload or on a
  teammate's screen, strings, fold rows and View file work
  from the marks on the board. The panel adds what only it can: open a PR,
  walk the cards in order, list every link of a card, drawn or not.
- Where you are belongs to each reader: it lives in the driver and shows in
  the reader's own camera and panel. Nothing on the shared board changes as
  someone reads: no highlight, and every string keeps its colour.
- PR Blackboard explains and never judges: no verdicts, approvals or
  written summaries. It runs no model either. Links come from parsing the
  code, which is fast, free and costs no GitHub quota for a public PR. It
  can't explain intent; the description does, so the PR card shows it whole.

## 2. One meaning per mark

| Mark | Means |
|---|---|
| A string's colour | Which string it is. Strings from one card share a colour; cards whose strings cross, run close or meet at one end get different ones. Colour by kind left nearly every string on a big board the same red |
| A string's label, in its colour | What the link means: `calls`, `uses`, `tests` or `imports` |
| Dashed string or card border | Unchanged code |
| Green row, `NEW` chip | Added lines; a declaration that is all new |
| Red row | Deleted lines |
| `→` in a card's gutter | This line calls another card |
| A fold row, `⋯ 23 lines` | Lines the card hides; the row opens View file there |
| File icon and `View file`, a card's last row | Opens the card's whole file at the head commit, the PR's changes inline |
| Grey rail by the whole file's line numbers | The card's own lines |
| A thin frame, a path above its cards | Every card of that file |
| `Private` chip on the PR card | The repository is private, and anyone who can open the board can read its cards |

The labels say what strings mean, so the board needs no legend.

## 3. What is pinned

| Element | Made of | Holds |
|---|---|---|
| PR card | component, alone in the first column | `owner/repo#n`, the `Private` chip, the state; the title, author, file count and `+N −M`; what the card limit left off; the whole description |
| Change card | component | One changed declaration |
| Context card | component, dashed, chip `UNCHANGED` | Unchanged code that calls or uses a thread's entry |
| Test card | component, chip `TESTS` | One test file, folded to its case names |
| File card | component | Changed lines outside every declaration: imports, config, docs |
| String | native arrow bound to both cards | One link, drawn as a curve through its bends |
| Label | native text in its string's colour | The link's kind |

Nothing else: no board title, sticky notes, rings or lane labels. Readers
write their own notes with Drawdy's tools.

Cards are components because code needs a monospace face and a colour per
token, which Drawdy's text lacks, and an iframe stays sharp at any zoom.
Strings and labels are native, so readers can move, restyle or add to them,
and they export with the board.

### 3.1 Which cards

- A **thread** is two or more changed declarations joined by links; each is
  a band, largest first. A class never starts one: its range holds every
  unchanged method.
- A thread gets at most one **context card**: the first unchanged,
  non-`@deprecated` declaration in the files read, its own file first, whose
  code holds a resolved reference to the thread's entry.
- A **test file** covers the declarations it has a `tests` link to; a file
  name alone is no evidence. It hangs under the first thread whose change
  cards it covers. A file card whose links all go into one thread hangs
  under it too, and so does a card that links into no thread when the
  thread is made of its file alone, so that file's cards sit together.
  Together they make the **row under** the band.
- Everything else goes in the **bottom row**: lone declarations, docs,
  config, and tests of those.
- **The card limit**, 100, counts the PR card and context cards. Cards fill band
  by band, each thread whole with its context card and row under, then the
  bottom row: code, then docs and config, then generated files, biggest
  changes first. When a thread has more entries than room, parts grown from
  its entries are tried too (along links, or calls alone), and the one that
  keeps more calls between its cards wins, then more links. Calls outrank
  type uses, which can join a whole file into one thread. The PR card and
  the loading view count what was left off.
- A deleted declaration gets no card of its own: only head files are read.
- Edge cases: a PR with fewer than two declarations gets a card per file,
  threaded by the references between them; a diff GitHub left out gets a
  file card that says so; with an empty description the PR card ends after
  its title and meta line.

### 3.2 Link finding

**A string is a fact.** A link exists only when the parser proves the one
declaration a name means. Anything unsure makes no link: an untyped
parameter, a call's result, dispatch chosen at run time, a member of an
unknown receiver, a name bound twice, a module not read. Nothing links by
name alone: name matching drew 51 wrong links of 162 on the scored PRs.
Neither the board nor the panel says links were left out: no count, note or
legend. The panel lists every resolved link, drawn or not, and nothing else.

Each language links through its pack's linker. A language with none, and any
file the parser can't trust (a leading `@flow`, or too many syntax errors,
`MAX_ERROR_SHARE` in `engine/syntax.ts`: React's Flow files broke the
parser), gets cards from line patterns and no strings.

**The parser.** It runs in the driver, so the board works with the panel
closed. A failed download, a grammar whose hash isn't its pin, or a parser
that won't run fails the open in words and pins nothing: a board whose
strings quietly came from line patterns would look as sure as one that
didn't. One file the parser can't read falls back to line patterns and is
no failure.

**The read tier** (`lib/pipeline/sources.ts`) reads at the head commit:

1. The changed code and test files, up to `READ`'s caps; past them, the
   largest changes in the PR's main languages, spread over its top-level
   folders. A private PR's files cost a request each, so they take at most
   half of what the token has left this hour, less 20 kept back, and the
   imports the other half. Code no parser reads is read for its diff, so a file GitHub
   sends no patch for is left out, unless it was added whole: its text
   gives the patch. Every file read is parsed, however much there is: a
   parse budget once left 27 of a Rust rewrite's 37 files without strings.
2. What each linker reads beside them: configs, imports, supertypes.
   Each path is read once; a 404 is a miss. Nothing scans for importers:
   that changed no link on the scored PRs.

**Units and changed lines.** A unit is a declaration a card can stand for
(per language in languages.md). A changed line belongs to the innermost unit
whose range, from its first attached comment, holds it. A deletion sits at
the head line after it, so a line deleted right before a declaration or its
comment belongs to that declaration. Added blank lines belong to nothing. A
change card spans its unit, from the first changed line when that comes
earlier. Changed lines outside every unit make file cards in runs; a run
inside a change card's shown lines joins it, and a run that is all import
statements is named `x.ts imports`.

**Links and kinds.** A resolved reference goes from the innermost card
holding it to the card standing for its target: the target's own card, the
card it nests in, or the file card showing its changed lines. Two cards that
nest make no link, so no string runs from a method to its own type. A pair
of cards gets one link:

| Kind | When |
|---|---|
| `tests` | From a test card |
| `context` | From the context card; its label and the panel say `calls` when a reference is a call, else `uses` |
| `calls` | A reference is the callee of a call, `new` or a decorator |
| `uses` | Any other reference but an import or export |
| `imports` | Only imports and exports |

The call rows of a `calls` link, else every reference row, get `→`. Its
string starts at the first changed call row, else the first call row, else
the first changed row, else the first. Docs and config link to nothing.

## 4. Layout

- `pinning.ts` places a new board in free space near the camera; a rebuilt
  one goes where the old PR card stands.
- The PR card stands alone in the first column, as tall as its description,
  so a description of any length pushes no card down and stretches no
  string.
- Each band runs left to right from its entry: callers sit left of what they
  call, since a new helper is easier to read once you've seen why it's
  needed. Column 0 holds the context card on the code's straight left edge.
  Later columns hold the cards at each call depth, each as wide as its
  column, so strings leave a column from one edge.
- Entries take the band's top; the first band's is level with the PR card.
  Every other card sits with its header level with a row that calls it (of
  those within `maxDrop`, the one nearest their mean), so that string runs
  flat. A card no such row calls starts at the top, so a long chain of calls
  doesn't turn into a staircase. Context links never place a card.
- Cards in a column stack in the order that keeps strings short and
  parallel: by the rows that call them, then sweeps that order each column
  by where its links pull, keeping the order whose straight-line strings
  cross least.
- A card in the row under goes centred under the cards it links to, else
  under each of them in turn; a card that links to none starts under its
  file's first card.
- The bottom row goes file by file, each test after the file whose card it
  covers. A file's cards stay on one line when one holds them, and files
  and lines stand 96 apart, room for a frame.
- **Files.** A file with two or more cards gets a frame when one frame holds
  them all and no other file's card: a thin grey rounded rect 16 round the
  cards, the path above them in mono, cut at a folder from the left when
  long. Cards a thread spreads out stay unframed, since a frame round part of
  a file would read as all of it. Frames sit under the cards and have no
  fill, so a click goes through to the board, and labels keep clear of the
  paths.
- Nothing is grouped, so a click selects one card.
- **Drags.** A drag moves a card and its strings' ends. Drawdy keeps the
  bends where they are and can't set them, so a string can't be re-routed
  after a drag without new undo steps and new ids. Labels sit beside an
  inner bend, where a drag can't change the curve's direction. A card
  dragged far kinks its strings near it; moving it back restores them.

### 4.1 Strings

**What gets a string.** Links route shortest first, since near links make
the strings that read best. A link gets a string when:

1. a route clears every card but its own two, makes no hook, and runs along
   no card's edge, where it would read as the card's border; of the routes
   that pass, the one crossing the fewest strings wins;
2. the board's strings, all told, still cross no more often than straight
   lines between the same ends would;
3. it is one of the nearest few of its kind into its card (`fanIn`): a type
   every handler uses would only tangle;
4. from the row under, it rises to a card above its own card, since a
   string running sideways crosses the board. A card there with links but
   no string keeps its shortest sideways link, so it never reads as having
   none.

Every other link is listed in the panel only. No route passes behind a card:
a component hides what runs under it. When the compact plan leaves links
undrawn, roomier plans are tried (`LAYOUT.roomier`); the plan that draws
more strings wins, then the one that crosses less, then the first.

**Ends.** Strings into one edge of a card meet at one point, each with its
own arrowhead. A string starts at the row that makes the link, on the
source's right edge; from the row under, at the card's top middle.

**Routes** (`layout/bends.ts`). Drawdy draws a Catmull-Rom spline through
`[start, ...bends, end]`; `lib/board/curve.ts` copies it, so clearance,
clicks and the preview see what the board shows. R1 runs across with a
downward sag, like string under its own weight: Drawdy ignores `roughness`
on arrows, so the hand-drawn look comes from geometry. R1' runs through
lanes between stacked cards when cards block R1; R2 goes up or down from
the lower rows; R3 runs flat in the bottom row; R4 arcs back over both cards
for a cycle. Bends follow a smoothstep, which never overshoots. A route that
runs past either end along its main axis hooks and is never drawn. Strings
never share a trunk: Drawdy's curve can't keep shared bends together, and a
reader could no longer follow one string end to end. Strings through one gap
run side by side.

**Colour.** All the strings that leave one card share its colour, from
`STRING_COLOURS` (`lib/board/palette.ts`). Two cards conflict when their
strings cross, meet at one end or run close; colours go out greedily, so a
PR always gets the same ones. A string is dashed when either end is a
context card.

**Labels.** One word in the string's colour, beside an inner bend, clear of
every card, label and string. A label that fits nowhere is dropped; the
string stays.

## 5. Steps

- Step 1 is the overview and step 2 the description. Then the code: each
  band's cards column by column, top to bottom, then its row under left to
  right; then the bottom row. Context cards are no steps. The order is fixed
  when the board is made (`review.order`, `stepsOf`).
- Next and Previous skip deleted cards, and the description when the PR card
  is gone. From a context card they go to the nearest step in board order.
- A new board lands with the PR card current and one flight to the overview:
  the board shows what changed while the panel says why. Picking up a board
  already pinned (opening the panel, or clicking a board) makes the PR card
  current, or the card the reader last clicked, and leaves the camera.
- The overview frames the code cards whole and the PR card down to the
  lowest code card, so a long description runs on below.
- Description makes the PR card current and flies to it, its top under
  Drawdy's toolbar when it is too tall to fit.
- Every move PR Blackboard makes clears Drawdy's selection first: a card
  left selected would be a second "you are here", and its toolbar would
  cover the card flown to. A fold-row click clears it too. Any other click on
  a card leaves it, since the reader may want to drag what they clicked.

## 6. Cards

- A change card shows its first line, each changed line with a little
  context, each row that calls another card, and folds the rest
  (`⋯ 23 lines`). Past `CARD.maxRows`, plain context goes first and the last
  fold reads `⋯ 18 more lines`; rows that start a string stay. A
  fold never hides a single line. Changed words are marked. A card shows
  only its own lines: those of a card nested in it fold.
- **Nothing hidden without a way to it.** `View file` ends every code, test
  and file card, except one that already shows its whole file, a removed
  file's card, and the PR card. A fold row opens it at the folded lines.
  That holds with the panel closed, and the panel offers View file for every
  code card.
- The header's first line holds the name, a chip (`NEW`, `UNCHANGED` or
  `TESTS` only) and `+N −M` (none on a context card); the second, the path
  and lines, its folders giving way first so the file's own name always
  shows. A method's name that doesn't fit loses its type from the left,
  never the method; the panel shows it whole.
- Cards that share a name add the name of what holds them, joined as their
  language joins a member to its type: `Primary.play()` beside
  `Loading.play()`, `class Article.Meta`, `Shape::area()`. A name that
  already carries its holder, as Go's `Server.Start()` does, and a name no
  other card has stay as they are.
- A test card lists its case names, groups bold, and keeps its code for View
  file. A context card shows a few rows. A file card shows the file's excerpt.
- Cards are inert HTML on a fixed row grid: their iframes can't report a
  click, so clicks arrive as `scene:click` with canvas coordinates and map
  back to rows. A card holds no link, since a driver can't open a page.
  Drawdy's drag bar stays out of sight, above the card's top edge, and a card
  given the pointer by Click to interact hands it straight back.
- **Theme.** Each card's page carries both themes and picks one by
  `prefers-color-scheme`. In an iframe that follows the frame's
  `color-scheme`, which Drawdy sets with its theme, so every reader sees the
  cards in their own theme, switching live, with nothing written to the
  board: no undo step, and a teammate's theme stays theirs. Safari follows
  the system's appearance instead (development.md, Drawdy host limits).
  Diff and syntax colours, and the unified-diff layout, are GitHub's.

### 6.1 The PR card

- It renders the whole description as GitHub-flavoured Markdown in GitHub's
  styles, however long: no fold, cut or fade.
- The description is untrusted. `marked` only lexes it; every tag on the
  card is one PR Blackboard writes, all text is escaped and links are inert.
  A `<details>` shows open on the card, since nothing there can be clicked
  open, and as a real one in the panel. Images and attachments show as
  chips, and nothing is fetched: everyone on the board sees a card, so
  fetching a URL from a description would send every viewer's address to a
  host the author chose. An inline run dense with `*`, `_` and `~` shows as
  typed, since `marked`'s emphasis scan grows with the square of their count
  (`render/markdown/lex.ts`).
- A component's height is fixed when it is made, for every viewer, and the
  driver can't measure HTML, so the description's height is estimated from
  GitHub's metrics, a little over Chrome's measure. The description clips
  at the estimate against a teammate's fonts.
- Inline code in a title shows as code on the card and in the panel. The
  panel has no Markdown parser, so titles reach it as segments.

## 7. Clicks and the camera

**Listening.** PR Blackboard subscribes to board clicks, removals,
replacements and the Escape key when Drawdy starts it, not when the panel
opens, so the board works without the panel. It watches camera moves and
window resizes only while the View file pane is open. It acts on the local reader's
gestures alone.

**Marks.** Every element carries `meta.prBlackboard` (`driver/board/elements.ts`):
a card's pin, name, size and click rows; a string's link, kind, ends and
colour as pinned; a frame's file. A click costs one read of the clicked
elements. A string or label click reads the board's marks once into an
index. Following a string and moving the camera need no review and no GitHub
request; View file loads the review (this device's copy, else GitHub) when
it first opens.

Drawdy lists every element under a click; a card wins over a label, and a
label over a string. A string counts only near its drawn curve.

| Click on | What happens |
|---|---|
| A fold row | The card becomes current, the selection clears, and View file opens at that row's lines |
| `View file` | The card becomes current, the selection clears, and View file opens at the card's first line |
| A string or its label | Follow it to its far end from the current card, else to the end it points at; the camera flies |
| Anywhere else on a card | It becomes current and the panel shows it; the camera stays. The pane closes unless the card was already current |

With the start or a repository view showing, a click on a board brings back
that board's reading view. A click on empty board does nothing: Drawdy sends
no event for it, so the pane stays until ✕, Esc, another card or a move.

| Reader | What works |
|---|---|
| Closed the panel | Everything above; reopening the panel shows the current card |
| Reloaded, panel never reopened | Everything above; View file loads this device's copy of the review |
| A teammate with PR Blackboard | Everything above, with no GitHub request until View file opens; then the review loads from GitHub |
| A teammate without it | Static cards and strings, nothing clickable |

**Camera.** The usable view is the screen less Drawdy's toolbar, the panel's
strip and the minimap's corner. The strip stays free with the panel closed:
the driver can't tell whether it is open. A step frames the card and the
cards its drawn strings join when they fit at reading zoom (`VIEW.minZoom`
keeps the cards' code readable); else the card alone, moved as little as it
can to take in the names of the cards it links to; then clear of the
minimap. The card wins over the names. The camera stays when the card
already shows whole, at reading zoom and clear of the minimap. A click never
moves the camera.

## 8. View file

- One pane on the board right of its card, opened from a fold row, the
  card's `View file` row or the panel's `View file`; never from a plain
  click. It shows the whole file at the head commit with the PR's changes
  inline, as GitHub shows an expanded diff: every head line with its number,
  added lines tinted and marked as on the cards, each deleted line where it
  stood, with no number. Its header names the path and
  `PR head 444dfb9 · 77 lines`, and the card's own lines sit on a rail. It
  opens at the fold's lines, else the card's first line. The PR card has
  none.
- A file it can't show whole falls back to the card's own diff with a note
  that says why: a removed file, a file GitHub didn't send, or one past the
  length limit. A file that isn't text or is empty says so.
- It has a fixed width in canvas units and pans and zooms with the cards. A
  floating element sits in screen space, so the pane is placed again on
  every camera move. It opens full screen: the camera brings the pane's top
  under Drawdy's toolbar, the card's right 240 beside it, at reading zoom,
  and the pane runs to the foot of the usable view.
- It never covers Drawdy's toolbar or the panel: it sits in a clip box the
  size of the usable view and slides under them as the cards do.
- Dragged by its header, it moves with the pointer, its header kept where it
  can be grabbed again; dropped, it pans and zooms with the board. It closes
  on ✕, Esc, a click on another card, or any move from the panel; nothing
  about it is remembered.
- The file comes from raw.githubusercontent.com, which costs a public PR no
  API quota; the session keeps the last few files, and a failed read is
  tried again on the next click. A file that arrives after the reader moved
  on opens nothing.

## 9. The panel

The driver owns all state and sends the panel a whole view on each change
(`shared/protocol.ts`). Five screens: start, a repository, the token,
loading, and reading a PR. Back goes to each screen's parent: a
repository's to the start view; the token view's to where it was opened; a
PR's to the repository it was opened from, else the start view. Back while
a PR loads cancels the open, and nothing is pinned.

- **Start.** One field: paste a PR link, which opens at once, as Enter does;
  only the driver decides what is a GitHub PR. Without a token the list shows
  the examples (`driver/panel/examples.ts`), whose titles ship in the bundle,
  so the start view costs no GitHub request. With one, it lists the
  repositories the token reads, and the field finds them by name, or opens
  one from a link to any of its pages or its clone address, under its name
  on GitHub when the list holds it. The footer
  shows the token's state, warns when GitHub requests run low, and opens the
  token view.
  There is no list of recently opened PRs.
- **A repository.** Its open PRs, newest first, then its closed and merged
  ones, most recently closed first. The field filters them, or opens a PR by
  its number.
- **The token** view: see development.md.
- **Loading**, as a CI job: `Reading the PR`, `Downloading the parser` (only
  when bytes come over the network, a row per language), `Reading N changed
  files` (a row per file), `Finding the lines`, `Pinning the cards`. Each
  step shows a count while it runs and its time once done. Warnings show as
  CI annotations as each is found, the card limit first. A failure keeps the
  view at its failed step, says why, and offers what fixes it: Try again,
  or the token view.
- **Reading.** A header with Back, the repository and number, Rebuild and
  Clear; a strip for a question, a rebuild's progress or an error; the PR's
  title, state, `+N −M`, author and file count; the current card; then a
  toolbar: Overview, Description, Previous, the position (`3 / 10`, or
  `– / 10` at an unchanged card) and Next.
  - At the PR card: the private notice, the warnings (shut until opened),
    then the whole description.
  - At a code card: its name and chip, `View file`, its path and lines, then its links by kind (`called by`, `used by`,
    `tested by`, `imported by`, `calls`, `uses`, `tests`, `imports`), each
    card named in board order and in its string's colour, or the text colour
    when the link has no string. The colour comes from the string's mark, so
    a picked-up board has it too; `STRING_TEXT` keeps each readable as panel
    text.
  - Before the first step: a line on how to start.
- **Keys.** `←` and `→` step while the reading view has focus, except in a
  region that scrolls, where they scroll it. Esc dismisses a question, else
  closes the View file pane.
- **Rebuild** reads the PR from GitHub again, ignoring this device's copy,
  and asks first when that costs more than the usual 2 requests. It pins the
  new board where the old PR card stands, then removes the old board's
  elements by their marks: two undo steps, so a failed read or pin leaves
  the old board whole, and the reader's notes stay. One rebuild runs at a
  time, and the reader may do anything meanwhile; the new board lands
  silently unless they are still reading it. An open of that PR waits for it.
- **Clear** always asks first, then removes the board's elements in one
  call, so one undo brings it back; notes and this device's copy stay. Then
  it goes where Back goes. Both are refused while a rebuild runs.
- Opening a PR already on the board at its head commit flies to its
  overview. A board at an older commit is another board: a new one is
  pinned.

## 10. Live checks

No test sees these. Before a release, check them on drawdy.io with the dev
server on a local board, in light and dark:

1. hono#5513 arrives in one add call and one undo removes it; strings and
   labels look as in the preview, with no hooks; no console errors.
2. After a reload, with the panel never reopened, a label click follows its
   string and a fold row opens View file.
3. After Next, no card keeps Drawdy's selection; at 1280 × 800 View file on
   `#dispatch()` opens right of the card, its top under the toolbar, and
   slides under the panel's strip.
   Back keeps the board, and a click on a card returns to its reading view.
4. View file opens full screen, then pans, zooms and drags with the board.
5. Switching Drawdy's theme turns every card and the pane at once, with no
   undo step and the pane's page not reloaded.
6. Rebuild on hono rebuilds in place; Clear takes its cards off, a shape of
   the reader's stays, one ⌘Z brings the board back, and a click on its PR
   card reads it again.
7. With the parser not yet stored, the first JavaScript or TypeScript PR
   shows the download step once, and a second does not. A small Python or Go
   PR opens with 2 GitHub requests.
8. The driver starts its parser worker, and Drawdy's shared worker stays
   free while hono opens.
9. On excalidraw#12237, the `handleCanvasPointerMove()` step keeps the
   card's gutter clear of the minimap.
