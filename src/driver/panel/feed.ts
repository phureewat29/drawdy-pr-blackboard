/**
 * Sending the panel its view: at once when a screen or a step changes, at most every `PROGRESS_MS` while a step's rows
 * do, as a PR loads many files a second.
 */

import type { Quota } from "../../lib/github/github.ts";
import type { PanelView } from "../../shared/protocol.ts";
import { noop, once } from "../../vendor/es-toolkit.ts";
import type { Channel } from "./channel.ts";
import type { Job, Progress } from "../report/progress.ts";
import { quotaLow } from "../report/warnings.ts";

const PROGRESS_MS = 50;

type PanelFeed = {
    push: () => void;
    /** `job` as an open's progress on the loading view; `first` runs before its first change. */
    loading: (job: Job, first?: () => void) => Progress;
    /** `job` as a rebuild's progress: its line names the step only, so its rows send nothing. */
    rebuild: (job: Job) => Progress;
};

type FeedState = { pending: ReturnType<typeof setTimeout> | null; pushed: number };

/** `view` is made when sent, from the screens' state at that moment. */
export const createPanelFeed = ({ channel, quota, view }: { channel: Channel; quota: () => Quota | null; view: () => PanelView }): PanelFeed => {
    const state: FeedState = { pending: null, pushed: 0 };

    const push = () => {
        if (state.pending) clearTimeout(state.pending);
        state.pending = null;
        state.pushed = Date.now();
        channel.post({ type: "view", view: view() });
    };

    /** `push` for a step's rows, the last change always sent. */
    const pushSoon = () => {
        if (state.pending) return;
        const wait = state.pushed + PROGRESS_MS - Date.now();
        if (wait <= 0) push();
        else state.pending = setTimeout(push, wait);
    };

    /** A step's or a parser's change shows at once, a file's by `rows`. Once the PR is read, a quota running low warns on its step. */
    const progressOf = (job: Job, first: () => void, rows: () => void): Progress => {
        const begin = once(first);
        const shown =
            <A extends unknown[]>(report: (...args: A) => void, show: () => void) =>
            (...args: A) => {
                begin();
                report(...args);
                show();
            };
        return {
            step: shown((step, state, words) => {
                job.step(step, state, words);
                if (step === "pr" && state === "done") job.warn("pr", quotaLow(quota(), Date.now()));
            }, push),
            chosen: shown(job.chosen, push),
            read: shown(job.read, rows),
            followed: shown(job.followed, rows),
            parser: shown(job.parser, push),
            pr: shown(job.pr, push),
        };
    };

    return { push, loading: (job, first = noop) => progressOf(job, first, pushSoon), rebuild: (job) => progressOf(job, noop, noop) };
};
