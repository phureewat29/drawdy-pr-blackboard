/**
 * The panel's screens, and the one place their state changes. Loading and reading go back to the repository the PR
 * was opened from, else the start view; the token view goes back to where it was opened. Every change sends the panel
 * its view.
 */

import type { Quota } from "../../lib/github/github.ts";
import type { Review } from "../../lib/board/review.ts";
import type { Result } from "../../lib/core/result.ts";
import type { AccessView, PanelError, PanelView, Parent } from "../../shared/protocol.ts";
import type { Channel } from "./channel.ts";
import { logShown, settle, type Failure } from "../report/failure.ts";
import { createPanelFeed } from "./feed.ts";
import { viewOf, type Kept, type Open, type Place, type Rebuilding, type RepoScreen, type Screen, type StartScreen, type TokenFrom, type TokenScreen } from "./view.ts";
import { createJob, type Job, type Progress, type StageKey, type Unread } from "../report/progress.ts";
import type { Repos } from "../github/repos.ts";
import { annotationOf, lineOf, listAnnotationOf, type Telling } from "../report/words.ts";

export type Loading = { job: Job; progress: Progress };

type ActionOutcome = Result<unknown, Failure> | void;

export type Screens = {
    phase: () => PanelView["phase"];
    /** Where a PR opened now goes back to: the repository on screen, else the start view, else where the PR on screen goes back to. */
    here: () => Parent;
    rebuilding: () => Rebuilding | null;
    push: () => void;
    /** The reader's next action: the error on show, if any, goes. */
    dismiss: () => void;
    showError: (error: PanelError) => void;
    /** Shows the action's failure, or a bug it throws, in words: over a list when `on` is one. */
    safely: (action: () => Promise<ActionOutcome>, on?: PanelError["on"]) => Promise<void>;

    toStart: () => void;
    toRepo: (owner: string, name: string) => void;
    toParent: () => void;
    /** Back from the screen on show, to its parent. The caller cancels an open under way first. */
    back: () => void;
    /** The token view, noting where it was opened and the PR whose failed open it may fix. Nothing when it shows already. */
    openToken: () => void;
    /** The PR whose failed open the token view was opened from, taken: it opens again once a token works. */
    takeResume: () => string | null;

    /** A link that isn't a PR: it stays in the view it came from, with why under the field. */
    refuseLink: (error: PanelError) => void;
    beginOpen: (shortRef: string, parent: Parent) => Loading;
    /** A pick-up of a pinned board: the loading view shows only once a step does, which this device's copy never takes, and only while the pick-up is `live`. */
    beginPickUp: (shortRef: string, live: () => boolean) => Loading;
    /** The open or pick-up failed: logged, and shown on its loading view at its failed step while that view is on screen, else on the reader's line. */
    fail: (job: Job, why: Failure) => void;
    /** The reading view of the board the navigator holds, going back to `parent`, else where it went back to. */
    land: (parent?: Parent) => void;
    noteUnread: (review: Review, unread: Unread) => void;

    /** A rebuild under way, from the press: its line shows on the reading view. */
    beginRebuild: (run: Rebuilding) => Progress;
    endRebuild: (run: Rebuilding) => void;
};

const START: Parent = { to: "start" };
const START_SCREEN: StartScreen = { phase: "start" };

type ScreensDeps = {
    channel: Channel;
    navigator: Place;
    quota: () => Quota | null;
    access: () => AccessView;
    repos: Pick<Repos, "list" | "page" | "refresh" | "enter">;
};

export const createScreens = ({ channel, navigator, quota, access, repos }: ScreensDeps): Screens => {
    /** The screen on show, and where the PR last opened or landed on goes back to. */
    const state: { screen: Screen; held: Parent | null } = { screen: START_SCREEN, held: null };
    const kept: Kept = { error: null, rebuilding: null, unread: new WeakMap() };
    const feed = createPanelFeed({ channel, quota, view: () => viewOf(state.screen, { kept, navigator, quota: quota(), now: Date.now(), access: access(), lists: repos }) });
    const { push } = feed;

    const showError = (error: PanelError) => {
        kept.error = error;
        push();
    };

    const telling = (step?: StageKey): Telling => ({ now: Date.now(), access: access(), step });

    const safely = async (action: () => Promise<ActionOutcome>, on: PanelError["on"] = "action") => {
        const outcome = await settle(action);
        if (!outcome || outcome.ok) return;
        logShown(outcome.error);
        showError(lineOf((on === "list" ? listAnnotationOf : annotationOf)(outcome.error, telling()), on));
    };

    /** A screen of the reader's choosing: the error on show goes. */
    const show = (next: Screen) => {
        state.screen = next;
        kept.error = null;
    };

    const toStart = () => {
        show(START_SCREEN);
        void safely(() => repos.refresh(), "list");
        push();
    };

    const toRepo = (owner: string, name: string) => {
        show({ phase: "repo", owner, name });
        void safely(() => repos.enter(owner, name), "list");
        push();
    };

    const toParent = () => {
        if (state.held?.to === "repo") return toRepo(state.held.owner, state.held.name);
        toStart();
    };

    /** Back from the token view: to the open it was opened from, to a repository only while the token works, else the start view. */
    const leaveToken = ({ from }: TokenScreen) => {
        if (from.phase === "loading") {
            state.screen = from;
            return push();
        }
        if (from.phase === "repo" && access().state === "saved") return toRepo(from.owner, from.name);
        toStart();
    };

    const back = () => {
        switch (state.screen.phase) {
            case "repo":
                return toStart();
            case "token":
                return leaveToken(state.screen);
            case "loading":
            case "reading":
                return toParent();
            case "start":
                return;
        }
    };

    /** The repository on screen, named as its lists read it. */
    const repoOf = ({ owner, name }: RepoScreen): RepoScreen => {
        const page = repos.page(owner, name);
        return { phase: "repo", owner: page.owner, name: page.name };
    };

    const tokenFrom = (): TokenFrom => {
        if (state.screen.phase === "repo") return repoOf(state.screen);
        return state.screen.phase === "loading" ? state.screen : START_SCREEN;
    };

    const openToken = () => {
        if (state.screen.phase === "token") return;
        const failed = state.screen.phase === "loading" && state.screen.open.job.failure() ? state.screen.open.shortRef : null;
        state.screen = { phase: "token", from: tokenFrom(), resume: failed };
        push();
    };

    const loadingOf = (shortRef: string, first?: (open: Open) => void): Loading => {
        const job = createJob();
        const open = { job, shortRef };
        return { job, progress: feed.loading(job, first && (() => first(open))) };
    };

    const fail = (job: Job, why: Failure) => {
        logShown(why);
        const failure = annotationOf(why, telling(job.at()));
        if (state.screen.phase !== "loading" || state.screen.open.job !== job) return showError(lineOf(failure, "action"));
        job.fail(failure);
        push();
    };

    const here = (): Parent => {
        switch (state.screen.phase) {
            case "start":
                return START;
            case "repo": {
                const { owner, name } = repoOf(state.screen);
                return { to: "repo", owner, name };
            }
            case "loading":
            case "reading":
                return state.screen.parent;
            case "token":
                return state.held ?? START;
        }
    };

    return {
        phase: () => state.screen.phase,
        here,
        rebuilding: () => kept.rebuilding,
        push,
        dismiss: () => {
            if (!kept.error) return;
            kept.error = null;
            push();
        },
        showError,
        safely,
        toStart,
        toRepo,
        toParent,
        back,
        openToken,
        takeResume: () => {
            if (state.screen.phase !== "token") return null;
            const { resume } = state.screen;
            state.screen = { ...state.screen, resume: null };
            return resume;
        },
        refuseLink: (error) => {
            if (state.screen.phase !== "repo") state.screen = START_SCREEN;
            showError(error);
        },
        beginOpen: (shortRef, parent) => {
            state.held = parent;
            const loading = loadingOf(shortRef);
            show({ phase: "loading", open: { job: loading.job, shortRef }, parent });
            return loading;
        },
        beginPickUp: (shortRef, live) =>
            loadingOf(shortRef, (open) => {
                if (live()) state.screen = { phase: "loading", open, parent: state.held ?? START };
            }),
        fail,
        land: (parent = state.held ?? START) => {
            state.held = parent;
            show({ phase: "reading", parent });
            push();
        },
        noteUnread: (review, unread) => void kept.unread.set(review, unread),
        beginRebuild: (run) => {
            kept.rebuilding = run;
            kept.error = null;
            push();
            return feed.rebuild(run.job);
        },
        endRebuild: (run) => {
            if (kept.rebuilding === run) kept.rebuilding = null;
            push();
        },
    };
};
