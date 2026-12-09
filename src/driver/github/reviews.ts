/** A PR's review: this device's copy when it has one for the head commit, else read from GitHub and built by the parser. */

import { count } from "../../lib/core/text.ts";
import { prRequests, type Github, type PrFile, type PrInfo, type Quota } from "../../lib/github/github.ts";
import type { BoardPlan } from "../../lib/board/layout.ts";
import type { Review } from "../../lib/board/review.ts";
import { parsePrUrl, prKey, shortRef, type PrRef } from "../../lib/github/pr-ref.ts";
import { err, ok, type Result } from "../../lib/core/result.ts";
import { inWords, type Failure } from "../report/failure.ts";
import type { Parser } from "../parser/parser.ts";
import type { Progress } from "../report/progress.ts";
import type { Storage } from "../host/storage.ts";
import { readsLeft } from "./quota.ts";

/** A review, with its board's plan when it was just built. */
type Loaded = { review: Review; plan: BoardPlan | null };

export type Reviews = {
    /** The review for a PR's current head, or why not. `fresh` reads GitHub again and builds it anew, past this device's copy and the last read. */
    load: (ref: PrRef, progress: Progress, fresh?: boolean) => Promise<Result<Loaded, Failure>>;
    /** A pinned board's review at its head commit, or why not: in words when the PR has new commits since. */
    at: (key: string, sha: string, progress: Progress) => Promise<Result<Review, Failure>>;
};

/** `quota` is the token's count after the last answer from GitHub's API, which a private PR's file reads spend. */
export const createReviews = ({ github, store, parser, quota = () => null }: { github: Github; store: Pick<Storage, "review" | "saveReview">; parser: Parser; quota?: () => Quota | null }): Reviews => {
    /** The PR and file list last read, so a retry after the parser failed costs no GitHub request. */
    const state: { lastRead: { key: string; pr: PrInfo; files: PrFile[] } | null } = { lastRead: null };

    const load: Reviews["load"] = async (ref, progress, fresh = false) => {
        const key = prKey(ref);
        progress.step("pr", "active");
        const again = !fresh && state.lastRead?.key === key ? state.lastRead : null;
        const info = again ? ok(again.pr) : await github.pr(ref);
        if (!info.ok) return info;
        const pr = info.value;
        progress.pr(pr);
        const kept = again || fresh ? null : await store.review(key, pr.headSha);
        if (kept) return ok({ review: kept, plan: null });
        // A big PR's file list takes a request per 100 files: the step counts them as they come, then says how many it took.
        const requests = prRequests(pr.changedFiles);
        const big = requests > prRequests(1);
        const answered = (n: number) => progress.step("pr", "active", { note: "GitHub requests", count: [n, requests] });
        const replies = { count: 1 };
        if (big) answered(replies.count);
        const listed = again ? ok(again.files) : await github.files(ref, pr.changedFiles, big ? () => answered(++replies.count) : undefined);
        if (!listed.ok) return listed;
        const files = listed.value;
        state.lastRead = { key, pr, files };
        progress.step("pr", "done", big ? { note: `${count(requests)} GitHub requests` } : {});
        const built = await parser.analyse(pr, files, progress, pr.private ? readsLeft(quota()) : null);
        if (!built.ok) return built;
        const { review, plan } = built.value;
        progress.step("link", "done");
        state.lastRead = null;
        await store.saveReview(key, review);
        return ok({ review, plan });
    };

    const at: Reviews["at"] = async (key, sha, progress) => {
        const kept = await store.review(key, sha);
        if (kept) return ok(kept);
        // A key is `owner/repo#123`, which reads as a PR reference.
        const ref = parsePrUrl(key);
        if (!ref) return err(inWords(`PR Blackboard can't tell which PR ${key} is.`));
        const loaded = await load(ref, progress);
        if (!loaded.ok) return loaded;
        const { review } = loaded.value;
        return review.pr.headSha === sha ? ok(review) : err(inWords(`${shortRef(ref)} has new commits since it was laid out here. Open it again to lay out the latest version.`, "New commits"));
    };

    return { load, at };
};
