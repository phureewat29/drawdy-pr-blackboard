import { describe, expect, it } from "@jest/globals";
import type { GithubFailure } from "../../lib/github/github.ts";
import type { Refused } from "./failure.ts";
import { annotationOf, lineOf, listAnnotationOf, permissionNeeded, rebuildFailureOf, sentenceOf, type Telling } from "./words.ts";

const NOW = Date.UTC(2026, 11, 4, 9, 0);
const IN_12 = NOW + 12 * 60_000;
const AT: Telling = { now: NOW };

describe("why an open failed, by what was sent to GitHub", () => {
    it("offers a token for a PR not found without one, says a refused token needs replacing, and sends a token's reader to GitHub", () => {
        expect(annotationOf({ kind: "not-found", token: "none" }, AT)).toEqual({
            title: "PR not found",
            detail: "Check the link. If the repository is private, add a GitHub token that can read it.",
            fix: "token",
        });
        // Trying again can't help: the refused token isn't sent again this session.
        expect(annotationOf({ kind: "not-found", token: "refused" }, AT)).toEqual({ title: "GitHub refused your token", detail: "It may have expired or been revoked. Replace it to open this PR.", fix: "token-only" });
        // Changing the token's repositories on GitHub may be enough, so Try again leads, Replace beside it.
        expect(annotationOf({ kind: "not-found", token: "sent" }, AT)).toEqual({
            title: "PR not found",
            detail: "Check the link. If it's right, add this repository to your token on GitHub, or wait for the organization to approve the token.",
            fix: "retry-or-token",
        });
    });

    it("asks a reader who turned off Drawdy's key store to turn it on when this device keeps a token", () => {
        const off = (login: string | null) => ({ state: "denied" as const, login, busy: null, error: null });
        expect(annotationOf({ kind: "not-found", token: "none" }, { now: NOW, step: "pr", access: off("ada") })).toEqual({
            title: "Turn on Drawdy's key store",
            detail: "Your GitHub token is kept there, and it's off for PR Blackboard.",
            fix: "permission",
        });
        expect(annotationOf({ kind: "rate-limited", resetAt: IN_12, token: "none" }, { now: NOW, step: "pr", access: off("ada") }).detail).toBe(
            "This network has used its 60 requests for the hour. Turn on Drawdy's key store to use your token, or try again in 12 minutes."
        );
        expect(annotationOf({ kind: "not-found", token: "none" }, { now: NOW, step: "pr", access: off(null) })).toMatchObject({ title: "PR not found", fix: "token" });
    });

    it("asks a reader signed out of Drawdy to sign in when this device keeps a token, and to sign in first to add one", () => {
        const out = (login: string | null) => ({ state: "signed-out" as const, login, busy: null, error: null });
        expect(annotationOf({ kind: "not-found", token: "none" }, { now: NOW, step: "pr", access: out("ada") })).toEqual({ title: "Sign in to Drawdy", detail: "Your GitHub token is kept in your Drawdy account. Then try again." });
        expect(annotationOf({ kind: "not-found", token: "none" }, { now: NOW, step: "pr", access: out(null) })).toEqual({
            title: "PR not found",
            detail: "Check the link. If the repository is private, sign in to Drawdy and add a GitHub token that can read it.",
            fix: "token",
        });
        expect(annotationOf({ kind: "rate-limited", resetAt: IN_12, token: "none" }, { now: NOW, step: "pr", access: out("ada") })).toEqual({
            title: "GitHub rate limit reached",
            detail: "This network has used its 60 requests for the hour. Sign in to Drawdy to use your token, or try again in 12 minutes.",
        });
    });

    it("offers a token for 5,000 requests an hour when the network's 60 run out, and only waiting when a token's run out", () => {
        expect(annotationOf({ kind: "rate-limited", resetAt: IN_12, token: "none" }, { now: NOW, step: "pr" })).toEqual({
            title: "GitHub rate limit reached",
            detail: "This network has used its 60 requests for the hour. Add a token for 5,000 an hour, or try again in 12 minutes.",
            fix: "token",
        });
        expect(annotationOf({ kind: "rate-limited", resetAt: IN_12, token: "refused" }, { now: NOW, step: "pr" }).detail).toBe("This network has used its 60 requests for the hour. Replace your token for 5,000 an hour, or try again in 12 minutes.");
        expect(annotationOf({ kind: "rate-limited", resetAt: IN_12, token: "sent" }, { now: NOW, step: "pr" })).toEqual({
            title: "GitHub rate limit reached",
            detail: "Your token has used its 5,000 GitHub requests for this hour. Try again in 12 minutes.",
        });
    });

    it("sends a token that can't read the repository to GitHub: for its permissions, or its organization's SSO", () => {
        expect(annotationOf({ kind: "no-access", sso: false }, AT)).toEqual({ title: "Token can't read PRs", detail: "On GitHub, set your token's Pull requests permission to Read-only, then try again.", fix: "retry-or-token" });
        expect(annotationOf({ kind: "no-access", sso: true }, AT)).toEqual({
            title: "SSO sign-in needed",
            detail: "This organization uses SSO. Sign in with SSO on GitHub, then create a new token and replace this one.",
            fix: "token-only",
        });
        // The PR read, its files refused: the token lacks Contents.
        expect(annotationOf({ kind: "no-access", sso: false }, { now: NOW, step: "files" })).toEqual({ title: "Token can't read the files", detail: "On GitHub, set your token's Contents permission to Read-only, then try again.", fix: "retry-or-token" });
    });
});

describe("GitHub out of reach", () => {
    it("is marked offline wherever it shows: an open's annotation, a list's failure, and the panel's line", () => {
        const offline: GithubFailure = { kind: "network" };
        expect(annotationOf(offline, AT)).toEqual({ title: "Can't reach GitHub", detail: "Check your connection and try again.", offline: true });
        expect(listAnnotationOf(offline, AT)).toEqual({ title: "Can't reach GitHub", detail: "Check your connection and try again.", offline: true });
        expect(lineOf(annotationOf(offline, AT), "action")).toEqual({ text: "Can't reach GitHub. Check your connection and try again.", on: "action", offline: true });
        expect(annotationOf({ kind: "http", status: 502 }, AT)).toEqual({ title: "GitHub error 502", detail: "Try again in a moment." });
    });
});

describe("a failure of Drawdy's, the parser's, or one already in words", () => {
    it("says what Drawdy refused for want of a permission, for the panel to say where to turn it on", () => {
        const refused = (command: Refused["command"]): Refused => ({ kind: "refused", command, type: "unauthorized", message: "Permission denied" });
        const details = (["command:scene:get-drawdy-elements", "command:scene:remove-drawdy-elements", "command:dom:window-size"] as const).map((c) => annotationOf(refused(c), AT));
        expect(details).toEqual([
            { title: "Permission needed", detail: "PR Blackboard can't read this board without it.", fix: "permission" },
            { title: "Permission needed", detail: "PR Blackboard can't clear the board without it.", fix: "permission" },
            { title: "Permission needed", detail: "PR Blackboard can't do this without it.", fix: "permission" },
        ]);
    });

    it("says a refusal of the key store's as it says the board's", () => {
        expect([permissionNeeded("command:secure-key-store:set"), permissionNeeded("command:secure-key-store:delete")].map(sentenceOf)).toEqual([
            "Permission needed. PR Blackboard can't save your token without it.",
            "Permission needed. PR Blackboard can't remove your token without it.",
        ]);
    });

    it("says what went wrong in Drawdy's or the browser's words as a sentence", () => {
        const runtime: Refused = { kind: "refused", command: "command:scene:add-drawdy-elements", type: "runtime", message: "no room" };
        expect(annotationOf(runtime, AT)).toEqual({ title: "Something went wrong", detail: "No room." });
        const said = (message: string) => sentenceOf(annotationOf({ kind: "unexpected", message }, AT));
        expect([said("no room"), said("The board is full!"), said("")]).toEqual(["Something went wrong. No room.", "Something went wrong. The board is full!", "Something went wrong."]);
    });

    it("says words already the reader's as they are, under their own title, else the failed step's", () => {
        const stopped = { kind: "in-words", message: "The parser stopped while reading this PR. Try again.", title: "Parser failed" } as const;
        expect(annotationOf(stopped, { now: NOW, step: "link" })).toEqual({ title: "Parser failed", detail: "The parser stopped while reading this PR. Try again." });
        const pin = { kind: "in-words", message: "Couldn't pin the board. Try again." } as const;
        expect(annotationOf(pin, { now: NOW, step: "pin" })).toEqual({ title: "Pinning failed", detail: "Couldn't pin the board. Try again." });
        expect(annotationOf(pin, AT)).toEqual({ title: "Couldn't open the PR", detail: "Couldn't pin the board. Try again." });
    });
});

describe("a failure as the panel's error line", () => {
    it("is its annotation as one sentence, carrying its fix: the token view for any token fix, Drawdy's permission as a notice", () => {
        expect(lineOf(annotationOf({ kind: "not-found", token: "refused" }, AT), "action")).toEqual({
            text: "GitHub refused your token. It may have expired or been revoked. Replace it to open this PR.",
            on: "action",
            fix: "token",
        });
        expect(lineOf(annotationOf({ kind: "rate-limited", resetAt: null, token: "sent" }, AT), "list")).toEqual({
            text: "GitHub rate limit reached. Your token has used its 5,000 GitHub requests for this hour. Try again in a few minutes.",
            on: "list",
        });
        const refused: Refused = { kind: "refused", command: "command:scene:get-drawdy-elements", type: "unauthorized", message: "unauthorized" };
        expect(lineOf(annotationOf(refused, AT), "list")).toEqual({ text: "Permission needed. PR Blackboard can't read this board without it.", on: "notice", fix: "permission" });
    });

    it("says what a failed open says, so a token kept while signed out asks to sign in, not for a token", () => {
        const out = { state: "signed-out" as const, login: "ada", busy: null, error: null };
        expect(lineOf(annotationOf({ kind: "not-found", token: "none" }, { now: NOW, access: out }), "action")).toEqual({
            text: "Sign in to Drawdy. Your GitHub token is kept in your Drawdy account. Then try again.",
            on: "action",
        });
    });

    it("says a rebuild failed before why: Try again rebuilds when GitHub is out of reach, and a PR GitHub no longer has says so", () => {
        expect(rebuildFailureOf({ kind: "network" }, AT)).toEqual({ text: "Couldn't rebuild. Can't reach GitHub. Check your connection and try again.", on: "action", fix: "rebuild", offline: true });
        expect(rebuildFailureOf({ kind: "not-found", token: "sent" }, AT)).toEqual({ text: "Couldn't rebuild. GitHub can't find this PR any more.", on: "action" });
    });

    it("names another board's rebuild that failed, with no Try again: there it would rebuild the board on screen", () => {
        expect(rebuildFailureOf({ kind: "network" }, AT, "acme/web#1199")).toEqual({ text: "Couldn't rebuild acme/web#1199. Can't reach GitHub. Check your connection and try again.", on: "action", offline: true });
        expect(rebuildFailureOf({ kind: "not-found", token: "refused" }, AT, "acme/web#1199")).toEqual({
            text: "Couldn't rebuild acme/web#1199. GitHub refused your token. It may have expired or been revoked.",
            on: "action",
            fix: "token",
        });
    });

    it("says what replacing a refused token is for only where the reader asked for it: an open, a list, but not a rebuild", () => {
        const refused: GithubFailure = { kind: "not-found", token: "refused" };
        expect([sentenceOf(annotationOf(refused, AT)), sentenceOf(listAnnotationOf(refused, AT)), rebuildFailureOf(refused, AT).text]).toEqual([
            "GitHub refused your token. It may have expired or been revoked. Replace it to open this PR.",
            "GitHub refused your token. It may have expired or been revoked. Replace it to see your repositories. Public PRs still open from a link.",
            "Couldn't rebuild. GitHub refused your token. It may have expired or been revoked.",
        ]);
    });
});
