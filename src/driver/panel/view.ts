import { chipOf, foldsOf, linkGroups, pinCard, whereOf } from "../../lib/board/card.ts";
import { HOURLY, prRequests, type PrInfo, type Quota } from "../../lib/github/github.ts";
import { lexMarkdown, markdownHtml } from "../../lib/render/markdown.ts";
import type { Pin, Review } from "../../lib/board/review.ts";
import { segments } from "../../lib/render/segments.ts";
import { shortRef } from "../../lib/github/pr-ref.ts";
import type { AccessView, CurrentCard, LoadingView, PanelError, PanelView, Parent, PrBlock, ReadingView, RepoView, Requests, StartView, TokenView } from "../../shared/protocol.ts";
import { memoize } from "../../vendor/es-toolkit.ts";
import type { Navigator } from "../board/navigator.ts";
import type { Job, Unread } from "../report/progress.ts";
import type { Repos } from "../github/repos.ts";
import { LOW_QUOTA, warningsOf } from "../report/warnings.ts";
import { clockOf } from "../report/when.ts";

export type Place = Pick<Navigator, "board" | "review" | "currentPin" | "colourOf" | "cards" | "current" | "total" | "hasPrevious" | "hasNext">;

/** An open or a pick-up; `shortRef` is the PR's `owner/repo#number`, which the loading view's tag names. */
export type Open = { job: Job; shortRef: string };

export type StartScreen = { phase: "start" };
/** The repository the reader is in, as they named it. */
export type RepoScreen = { phase: "repo"; owner: string; name: string };
type LoadingScreen = { phase: "loading"; open: Open; parent: Parent };
type ReadingScreen = { phase: "reading"; parent: Parent };
/** Where the token view was opened, which its Back returns to: from the reading view, the start view. */
export type TokenFrom = StartScreen | RepoScreen | LoadingScreen;
/** The token view; `resume` is the PR whose failed open it was opened from, which opens again once a token is saved. */
export type TokenScreen = { phase: "token"; from: TokenFrom; resume: string | null };

export type Screen = StartScreen | RepoScreen | TokenScreen | LoadingScreen | ReadingScreen;

/** The one rebuild that may run, from the moment it is asked for: its board, its own steps, and when it ends. */
export type Rebuilding = { key: string; shortRef: string; job: Job; done: Promise<void> };

/** The error shows until the reader's next action; `unread` has none for a stored review, read before this session. */
export type Kept = { error: PanelError | null; rebuilding: Rebuilding | null; unread: WeakMap<Review, Unread> };

/** What reading a PR from GitHub again costs, when its file list runs past one page: the PR, then each page, of the hour's limit. */
const rebuildCostOf = (changedFiles: number, withToken: boolean): ReadingView["rebuildCost"] => {
    const requests = prRequests(changedFiles);
    return requests > prRequests(1) ? { files: changedFiles, requests, limit: withToken ? HOURLY.token : HOURLY.none } : null;
};

/** Each review's description as the panel shows it, rendered once: a rebuild sends views many times a second. */
const descriptionOf = memoize((review: Review): string | null => (review.pr.body.trim() ? markdownHtml(lexMarkdown(review.pr.body), "page") : null), { cache: new WeakMap() });

/**
 * What the panel says about the current card. At the PR card: the whole description. At a code card: its name, chip
 * and place, and its links by kind, each in its string's colour (`colourOf`) when it has one.
 */
export const currentCardOf = (review: Review, pin: Pin, colourOf: (link: string) => number | null): CurrentCard =>
    pin.kind === "pr"
        ? { kind: "pr", description: descriptionOf(review) }
        : {
              kind: "code",
              pin: pin.id,
              name: pin.name,
              status: chipOf(pin),
              where: whereOf(pin),
              links: linkGroups(pin, review).map((g) => ({ word: g.word, chips: g.links.map((c) => ({ ...c, colour: colourOf(c.link) })) })),
              canReadAll: foldsOf(pinCard(pin, review)).length > 0,
          };

/** Named by its PR when seen from another board. */
const rebuildLine = (run: Rebuilding, on: string | undefined): string => (on === run.key ? run.job.current() : `${run.shortRef} · ${run.job.current()}`);

const prOf = (pr: PrInfo): PrBlock => ({ title: segments(pr.title), state: pr.state, additions: pr.additions, deletions: pr.deletions, author: pr.author, files: pr.changedFiles });

const requestsOf = (quota: Quota, now: number): Requests => ({
    left: quota.left,
    limit: quota.limit,
    low: quota.left <= LOW_QUOTA,
    ofToken: quota.limit > HOURLY.none,
    resets: quota.left <= LOW_QUOTA && quota.resetAt > now ? clockOf(quota.resetAt) : null,
});

type ViewInput = { kept: Kept; navigator: Place; quota: Quota | null; now: number; access: AccessView; lists: Pick<Repos, "list" | "page"> };

const every = ({ kept, access }: ViewInput) => ({ error: kept.error, access });

const startView = (input: ViewInput): StartView => ({
    phase: "start",
    ...every(input),
    requests: input.quota && requestsOf(input.quota, input.now),
    repos: input.lists.list(),
});

const tokenView = (screen: TokenScreen, input: ViewInput): TokenView => {
    const list = input.lists.list();
    return {
        phase: "token",
        ...every(input),
        requests: input.quota && requestsOf(input.quota, input.now),
        resume: screen.resume,
        repositories: list?.status === "ready" ? list.total : null,
    };
};

const repoView = ({ owner, name }: RepoScreen, input: ViewInput): RepoView => ({ phase: "repo", ...every(input), repo: input.lists.page(owner, name) });

const loadingView = ({ open, parent }: LoadingScreen, input: ViewInput): LoadingView => {
    const info = open.job.info();
    return {
        phase: "loading",
        ...every(input),
        shortRef: open.shortRef,
        pr: info && prOf(info),
        private: info?.private ?? false,
        warnings: open.job.warnings(),
        parent,
        loading: open.job.steps(),
        failure: open.job.failure(),
    };
};

/** A click on another board's card drops the review until that board is picked up: the start view meanwhile. */
const readingView = ({ parent }: ReadingScreen, input: ViewInput): ReadingView | StartView => {
    const { kept, navigator, quota, now, access } = input;
    const review = navigator.review();
    if (!review) return startView(input);
    const warnings = warningsOf(review, kept.unread.get(review), quota, now);
    const pinId = navigator.currentPin();
    const pin = pinId ? review.pins.find((p) => p.id === pinId) : undefined;
    return {
        phase: "reading",
        ...every(input),
        shortRef: shortRef(review.pr.ref),
        pr: prOf(review.pr),
        private: review.pr.private,
        warnings,
        parent,
        total: navigator.total(),
        cards: navigator.cards(),
        current: navigator.current(),
        hasPrevious: navigator.hasPrevious(),
        hasNext: navigator.hasNext(),
        card: pin ? currentCardOf(review, pin, navigator.colourOf) : null,
        rebuildCost: rebuildCostOf(review.pr.changedFiles, access.state === "saved"),
        rebuilding: kept.rebuilding ? rebuildLine(kept.rebuilding, navigator.board()?.key) : null,
    };
};

export const viewOf = (screen: Screen, input: ViewInput): PanelView => {
    switch (screen.phase) {
        case "start":
            return startView(input);
        case "repo":
            return repoView(screen, input);
        case "token":
            return tokenView(screen, input);
        case "loading":
            return loadingView(screen, input);
        case "reading":
            return readingView(screen, input);
    }
};
