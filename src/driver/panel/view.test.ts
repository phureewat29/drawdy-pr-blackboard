import { describe, expect, it } from "@jest/globals";
import type { Review } from "../../lib/board/review.ts";
import type { AccessView } from "../../shared/protocol.ts";
import { honoFixture } from "../../test/fixture.ts";
import { viewOf, type Place } from "./view.ts";

/** The reading view of hono#5513 as if it changed `files` files, the reader with a token saved or not, before the first step. */
const viewAt = (files: number, access: AccessView["state"], unpinned: Review["unpinned"] = { functions: 0, files: 0 }) => {
    const { pr } = honoFixture();
    const review: Review = { pr: { ...pr, changedFiles: files }, files: [], mode: "units", pins: [], links: [], bands: [], order: [], unpinned };
    const navigator: Place = {
        board: () => null,
        review: () => review,
        currentPin: () => null,
        colourOf: () => null,
        cards: () => 0,
        current: () => 0,
        total: () => 0,
        hasPrevious: () => false,
        hasNext: () => false,
    };
    const view = viewOf(
        { phase: "reading", parent: { to: "start" } },
        {
            kept: { error: null, rebuilding: null, unread: new WeakMap() },
            navigator,
            quota: null,
            now: 0,
            access: { state: access, login: null, busy: null, error: null },
            lists: { list: () => null, page: (owner, name) => ({ owner, name, private: false, prs: { status: "loading" } }) },
        }
    );
    if (view.phase !== "reading") throw new Error(`the ${view.phase} view, not the reading view`);
    return view;
};

describe("what a rebuild costs", () => {
    it.each([
        [4, "none", null],
        [100, "none", null],
        [101, "none", { files: 101, requests: 3, limit: 60 }],
        [2188, "none", { files: 2188, requests: 23, limit: 60 }],
        [2188, "saved", { files: 2188, requests: 23, limit: 5000 }],
    ] as const)("is said for %i files, token %s, only when it is more than the usual 2 GitHub requests", (files, access, cost) => {
        expect(viewAt(files, access).rebuildCost).toEqual(cost);
    });
});

describe("the reading view's warnings", () => {
    it("stay set in the reading view, before the first step too: what the board can't show, as its PR card has them", () => {
        const view = viewAt(0, "none", { functions: 28, files: 2 });
        expect(view.card).toBeNull();
        expect(view.warnings.map((a) => a.title)).toEqual(["Card limit reached"]);
    });
});
