/**
 * Bringing a board's review to the panel: opening a PR from its link, which pins its board unless it is there
 * already, and picking up a board already pinned when the panel opens or the reader clicks one. Only the newest goes
 * on: an open stops an open or a pick-up under way, and a pick-up stops an older one. A pick-up never begins while an
 * open runs: the reader's click never takes an open's place, so Back still cancels it. Back cancels between steps:
 * nothing is pinned after, what an add under way placed comes off once it lands, and its failure shows nowhere.
 */

import type { Review } from "../../lib/board/review.ts";
import { centreOf } from "../../lib/core/geometry.ts";
import { nearestTo } from "../../lib/board/placement.ts";
import { parsePrUrl, prKey, shortRef, type PrRef } from "../../lib/github/pr-ref.ts";
import { ok } from "../../lib/core/result.ts";
import type { PanelError, Parent } from "../../shared/protocol.ts";
import { boardIndexOf, markedByPr, markedOf, pinnedAt, rectsOf, type Marked, type Sweeper } from "../board/board.ts";
import { viewportOf } from "../host/camera.ts";
import type { Channel } from "../panel/channel.ts";
import type { Ddp } from "../host/ddp.ts";
import { DONE, settle, type Done } from "../report/failure.ts";
import type { Navigator } from "../board/navigator.ts";
import { pinBoard, type Pinning } from "../board/pinning.ts";
import type { Job } from "../report/progress.ts";
import type { Reviews } from "../github/reviews.ts";
import type { Loading, Screens } from "../panel/screens.ts";
import { createSlot } from "./slot.ts";
import { cardLimit, listCut, noDiff } from "../report/warnings.ts";

const NOT_A_PR: PanelError = { text: "Only GitHub PR links work, like github.com/owner/repo/pull/123.", on: "field" };

export type Opener = {
    /**
     * Opens a PR: one add call for the whole board (one undo step), then one flight to the overview with the PR card
     * current. A failure on the way stays in the loading view, at its failed step. Back and Clear go to `parent`.
     */
    openPr: (url: string, parent: Parent) => Promise<void>;
    /** Opens the panel on the board being read, or picks one up. */
    openPanel: () => Promise<Done>;
    /** With the panel open, a click that moved the reader to another board loads that board's review for it. */
    followBoard: () => Promise<Done>;
    cancel: () => void;
};

/** `sweeper` takes off a board pinned for an open that was cancelled while its add ran, as Clear takes one off. */
type OpenerDeps = { ddp: Ddp; channel: Channel; navigator: Navigator; screens: Screens; reviews: Reviews; pinning: Pinning; sweeper: Sweeper };

const warnBuilt = (job: Job, review: Review) => {
    job.warn("pr", listCut(review));
    job.warn("files", noDiff(review));
    job.warn("pin", cardLimit(review.unpinned));
};

export const createOpener = ({ ddp, channel, navigator, screens, reviews, pinning, sweeper }: OpenerDeps): Opener => {
    const opens = createSlot<Job>();
    const { alive } = opens;
    /** The pick-up under way, by a token of its own. */
    const pickUps = createSlot<object>();

    /** Runs a pick-up as the newest: `live` tells it, between steps, whether a newer pick-up, an open or Back has stopped it. */
    const pickingUp = (run: (live: () => boolean) => Promise<Done>): Promise<Done> => {
        const mine = {};
        void pickUps.begin(mine);
        return run(() => pickUps.alive(mine)).finally(() => pickUps.end(mine));
    };

    /**
     * A pinned board's review for the panel, and the pick-up's job, whose loading view says why a later step failed.
     * Null when the review can't be had, which `screens.fail` says, or when the pick-up was stopped.
     */
    const pickUpReview = async (live: () => boolean, key: string, sha: string): Promise<{ review: Review; job: Job } | null> => {
        if (!live()) return null;
        const { job, progress }: Loading = screens.beginPickUp(key, live);
        const loaded = await settle(() => reviews.at(key, sha, progress));
        if (!live()) return null;
        if (!loaded.ok) {
            screens.fail(job, loaded.error);
            return null;
        }
        if (screens.phase() === "loading") screens.noteUnread(loaded.value, job.unread());
        return { review: loaded.value, job };
    };

    const nearest = async (boards: Map<string, Marked[]>): Promise<string | undefined> => {
        const cards = [...boards].flatMap(([key, elements]) => elements.filter((e) => e.mark.part === "pr").map((e) => ({ key, id: e.id })));
        const [rects, view] = await Promise.all([rectsOf(ddp, cards.map((c) => c.id)), viewportOf(ddp)]);
        const found = nearestTo(cards.map((c) => ({ key: c.key, rect: rects.get(c.id) })), view ? centreOf(view) : { x: 0, y: 0 });
        return found ?? [...boards.keys()][0];
    };

    /**
     * Picks up a board already pinned: the one the reader is on (the last card they clicked), else the one nearest the
     * middle of the screen. The PR card is current unless they clicked another card, and the camera stays where it is.
     */
    const pickUp = (): Promise<Done> =>
        pickingUp(async (live) => {
            const marked = await markedByPr(ddp);
            if (!marked.ok) return marked;
            const boards = marked.value;
            if (boards.size === 0) return DONE;
            const on = navigator.board();
            const key = on && boards.has(on.key) ? on.key : await nearest(boards);
            const elements = (key && boards.get(key)) || [];
            // A reload between a rebuild's add and its removal leaves two boards of one PR: the newest, last in Drawdy's scene order, is the one to read.
            const sha = on && on.key === key ? on.sha : (elements.findLast((e) => e.mark.part === "pr")?.mark.sha ?? elements.at(-1)?.mark.sha);
            if (!key || !sha) return DONE;
            const parent = screens.here();
            const picked = await pickUpReview(live, key, sha);
            if (!picked) return DONE;
            const was = on && on.key === key && on.sha === sha ? navigator.currentPin() : null;
            navigator.set(boardIndexOf(key, sha, elements), picked.review);
            screens.land(parent);
            await navigator.focus(was ?? "pr");
            return DONE;
        });

    const openPanel = async (): Promise<Done> => {
        const opened = await channel.open();
        if (!opened.ok) return opened;
        if (opens.busy() || pickUps.busy()) {
            screens.push();
            return DONE;
        }
        if (navigator.review()) {
            screens.land();
            return DONE;
        }
        // A board on the canvas is picked up: why it can't be shows on its loading view, else on the reader's line.
        return pickUp().finally(screens.push);
    };

    /** Reads the PR and lands on its board, pinned unless it is there at the PR's head commit. Each step goes ahead only while the open is under way. */
    const pinAndLand = async (ref: PrRef, parent: Parent, { job, progress }: Loading): Promise<Done> => {
        const key = prKey(ref);
        // The board being rebuilt opens once the rebuild has landed: two boards of one PR at once would be one board of twice the cards.
        const rebuilding = screens.rebuilding();
        if (rebuilding?.key === key) await rebuilding.done;
        if (!alive(job)) return DONE;
        const loaded = await reviews.load(ref, progress);
        if (!alive(job)) return DONE;
        if (!loaded.ok) return loaded;
        const { review, plan } = loaded.value;
        if (plan) screens.noteUnread(review, job.unread());
        warnBuilt(job, review);
        const sha = review.pr.headSha;
        const landOn = (elements: Marked[]): Promise<Done> => {
            navigator.set(boardIndexOf(key, sha, elements), review);
            screens.land(parent);
            return navigator.overview();
        };
        const onBoard = await markedOf(ddp, key);
        if (!onBoard.ok) return onBoard;
        if (!alive(job)) return DONE;
        if (pinnedAt(onBoard.value, sha)) return landOn(onBoard.value);
        const placed = await pinBoard(pinning, review, plan, progress);
        if (!placed.ok) return placed;
        const pinned = alive(job) ? await markedOf(ddp, key) : ok([]);
        if (!pinned.ok) return pinned;
        // Back came while the add, or the read after it, ran: what this add placed comes off, so no board the reader backed out of is left.
        if (!alive(job)) return sweeper.remove(placed.value);
        job.step("pin", "done");
        return landOn(pinned.value);
    };

    const openPr = async (url: string, parent: Parent) => {
        const ref = parsePrUrl(url);
        if (!ref) return screens.refuseLink(NOT_A_PR);
        const loading = screens.beginOpen(shortRef(ref), parent);
        loading.progress.step("pr", "active");
        // Opens run one at a time: a cancelled one stops holding the next at once, and finishes its read unseen.
        pickUps.cancel();
        const stopped = opens.begin(loading.job);
        const done = settle(() => pinAndLand(ref, parent, loading)).then((landed) => {
            if (landed.ok) return;
            if (alive(loading.job)) screens.fail(loading.job, landed.error);
            else console.warn("[pr-blackboard] a cancelled open failed", landed.error);
        });
        await Promise.race([done, stopped]);
        opens.end(loading.job);
    };

    /** Does nothing while an open runs: the reader's click mustn't take its place, and Back must still cancel it. */
    const followBoard = async (): Promise<Done> => {
        const on = navigator.board();
        if (!channel.isReady() || !on || navigator.review() || opens.busy()) return DONE;
        const parent = screens.here();
        return pickingUp(async (live) => {
            const picked = await pickUpReview(live, on.key, on.sha);
            if (!picked) return DONE;
            // The panel names each link in its string's colour, which the board's marks hold.
            const indexed = await navigator.indexBoard();
            if (!live()) return DONE;
            if (!indexed.ok) {
                screens.fail(picked.job, indexed.error);
                return DONE;
            }
            navigator.attach(picked.review);
            screens.land(parent);
            return DONE;
        });
    };

    return {
        openPr,
        openPanel,
        followBoard,
        cancel: () => {
            pickUps.cancel();
            opens.cancel();
        },
    };
};
