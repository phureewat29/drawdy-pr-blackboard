/** The driver owns all state and sends the panel a whole view on every change, never a patch. */

import type { PrState } from "../lib/github/github.ts";
import type { Segment } from "../lib/render/segments.ts";

export type StageState = "todo" | "active" | "done" | "warning" | "failed";

/** A language's parser (`Rust`), or with `file`, a changed file's path. */
export type StageRow = { label: string; state: StageState; file?: true };

/** `note` is muted after the label (`23 GitHub requests`); `meta`, a count while it runs (`12 / 40`) or its time (`1.2 s`); at most 10 `rows`, then `more`. */
export type LoadStage = { key: string; label: string; note?: string; state: StageState; meta?: string; rows?: StageRow[]; more?: number };

/**
 * What the board can't show, or why an open failed. `fix` says what would fix a failure: the token view before Try
 * again (`token`), instead of it (`token-only`) or after it (`retry-or-token`), or Drawdy's permission (`permission`).
 */
export type Annotation = { title: string; detail: string; fix?: "token" | "token-only" | "retry-or-token" | "permission"; offline?: true };

/**
 * The token's state, never the token. `saved`: GitHub takes it; `refused`: GitHub turned it down; `signed-out`: the
 * reader must sign in to Drawdy, which keeps it; `denied`: the reader turned down Drawdy's key store.
 */
export type AccessView = {
    state: "none" | "saved" | "refused" | "signed-out" | "denied";
    login: string | null;
    /** `loading` reads the key store; `checking` asks GitHub about a pasted token. */
    busy: "loading" | "checking" | "removing" | null;
    /** Why a check, saving or removing failed; `permission`: Drawdy's key store is off for PR Blackboard, and the panel says where to turn it on. */
    error: { text: string; fix?: "permission" } | null;
};

/** `word` is the kind (`called by`); a chip's `colour` is its string's, null when the link has none. */
type LinkKindRow = { word: string; chips: { link: string; name: string; colour: number | null }[] };

export type CodeCard = {
    kind: "code";
    pin: string;
    name: string;
    /** Changed code has none. */
    status: "NEW" | "UNCHANGED" | "TESTS" | null;
    /** `src/hono-base.ts · 411–471`. */
    where: string;
    links: LinkKindRow[];
    canReadAll: boolean;
};

/** `description` is the whole description as HTML, null when the PR has none. */
export type PrCardView = { kind: "pr"; description: string | null };

export type CurrentCard = CodeCard | PrCardView;

type Failed = { status: "failed"; failure: Annotation };

/** `more`: null when GitHub has nothing left, else whether the next page is loading. */
export type Page<Row> = { rows: Row[]; total: number; more: "idle" | "loading" | null };

/** `open` counts its open PRs: null when the token can't read PRs. */
export type RepoRow = { owner: string; name: string; private: boolean; open: number | null };

/** By most recent push. `notice`: why the counts are missing. */
export type RepoList = { status: "loading" } | Failed | ({ status: "ready"; notice: Annotation | null } & Page<RepoRow>);

/** `when` is ready to show: `opened 2 days ago`, `merged 3 hours ago`, `closed Nov 30`. */
export type PrRow = { number: number; title: Segment[]; author: string; state: PrState; when: string };

/** Open by opened time, then closed and merged by closed time, each newest first. */
export type PrList = { status: "loading" } | Failed | { status: "ready"; open: Page<PrRow>; closed: Page<PrRow> };

/**
 * `on` says where it shows. `field`: under the field, for what the reader typed or pasted. `list`: over a list whose
 * read or next page failed, its rows kept. `action`: on the strip under the header, or over the list on the start and
 * repository views. `notice`, Drawdy refused a command: where `action` shows, amber. `fix`: the token view, the strip's
 * Try again for a failed rebuild, or Drawdy's permission, whose menu path the panel adds to `text`.
 */
export type PanelError = { text: string; on: "field" | "list" | "action" | "notice"; fix?: "token" | "rebuild" | "permission"; offline?: true };

export type Example = { url: string; shortRef: string; title: Segment[]; colour: string };

/** `low`: few enough left to warn about; `ofToken`: the token's hourly requests, not the network's; `resets` (`3:40 PM`) only while low. */
export type Requests = { left: number; limit: number; low: boolean; ofToken: boolean; resets: string | null };

/** `files`, `additions` and `deletions` as GitHub counts them. */
export type PrBlock = { title: Segment[]; state: PrState; additions: number; deletions: number; author: string; files: number };

/** Where Back and Clear go from a PR: the repository it was opened from, else the start view. */
export type Parent = { to: "start" } | { to: "repo"; owner: string; name: string };

export type RepoPage = { owner: string; name: string; private: boolean; prs: PrList };

type Every = {
    /** Why the reader's last action failed, until their next action. */
    error: PanelError | null;
    access: AccessView;
};

export type StartView = Every & {
    phase: "start";
    requests: Requests | null;
    /** Null until a token can be used: the examples show instead. */
    repos: RepoList | null;
};

export type RepoView = Every & { phase: "repo"; repo: RepoPage };

export type TokenView = Every & {
    phase: "token";
    requests: Requests | null;
    /** The PR whose failed open led here: it opens again once a token is saved. */
    resume: string | null;
    /** How many repositories the token sees, once they are listed. */
    repositories: number | null;
};

type OpenPr = {
    /** `owner/repo#number`. */
    shortRef: string;
    /** In a private repository: its board holds code not everyone may read. */
    private: boolean;
    warnings: Annotation[];
    parent: Parent;
};

export type LoadingView = Every &
    OpenPr & {
        phase: "loading";
        /** Null until GitHub has answered. */
        pr: PrBlock | null;
        loading: LoadStage[];
        failure: Annotation | null;
    };

export type ReadingView = Every &
    OpenPr & {
        phase: "reading";
        pr: PrBlock;
        /** Steps: the overview, the description, then the code cards; never unchanged context. */
        total: number;
        /** Every card on the canvas, the PR card and context included: what Clear removes. */
        cards: number;
        /** 0 the overview, 1 the description, then the code; null before the first step or at an unchanged card. */
        current: number | null;
        hasPrevious: boolean;
        hasNext: boolean;
        card: CurrentCard | null;
        /** Set only past the usual 2 GitHub requests: the panel asks first. */
        rebuildCost: { files: number; requests: number; limit: number } | null;
        /** The step a running rebuild has reached, in the loading view's words. */
        rebuilding: string | null;
    };

export type PanelView = StartView | RepoView | TokenView | LoadingView | ReadingView;

export type DriverToWebview = { type: "theme"; css: string } | { type: "view"; view: PanelView };

/** What the panel sends: `driver/panel/channel.ts` checks each message against this before it acts on it. */
export type WebviewToDriver =
    | { type: "ready" }
    | { type: "open"; url: string }
    /** From a row, or typed by the reader: `owner/name` or a repository link. */
    | { type: "repo"; owner: string; name: string }
    | { type: "more"; list: "repos" | "open" | "closed" }
    /** Reads the key store again when the token can't be used, else the list on screen. */
    | { type: "reload" }
    | { type: "next" }
    | { type: "previous" }
    | { type: "overview" }
    /** Also flies the camera to the PR card. */
    | { type: "description" }
    | { type: "follow"; link: string }
    | { type: "read-all" }
    /** In the old board's place. */
    | { type: "rebuild" }
    /** Takes the board off the canvas, then goes where Back goes. */
    | { type: "clear" }
    /** Closes Read all: Esc in the panel. */
    | { type: "close" }
    | { type: "token" }
    /** While loading, cancels the open first, pinning nothing. The board stays. */
    | { type: "back" }
    | { type: "save-token"; token: string }
    | { type: "remove-token" };
