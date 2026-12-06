/**
 * Failures in the reader's words. A failure's annotation (title, detail, fix) is its one statement: a failed open
 * shows it under its step, and the panel's error line and Read all's page are made from it. GitHub out of reach is
 * marked `offline`. Where to turn on a permission Drawdy refused is the panel's to say (`fix: "permission"`).
 */

import type { DriverCommand } from "@drawdy/driver-protocol";
import { HOURLY, type GithubFailure } from "../../lib/github/github.ts";
import { count } from "../../lib/core/text.ts";
import type { AccessView, Annotation, PanelError } from "../../shared/protocol.ts";
import { upperFirst } from "../../vendor/es-toolkit.ts";
import { isGithubFailure, type Failure } from "./failure.ts";
import type { StageKey } from "./progress.ts";

/** What the reader asked for when it failed: an open (pick-ups and panes too), a list, or a rebuild. */
type Task = "open" | "list" | "rebuild";

/** When a failure is told: `now` for a rate limit's reset, the token's state, the step it failed at, if any, and its task. */
export type Telling = { now: number; access?: AccessView; step?: StageKey; task?: Task };

/** What PR Blackboard can't do while Drawdy refuses it a command for want of a permission, by the command. */
const DOING: Partial<Record<DriverCommand["type"], string>> = {
    "command:scene:get-drawdy-elements": "read this board",
    "command:scene:query-rect": "read this board",
    "command:scene:add-drawdy-elements": "add cards to the board",
    "command:scene:remove-drawdy-elements": "clear the board",
    "command:dom:upsert-floating-element": "open Read all",
    "command:camera:get-info": "follow the camera",
    "command:camera:canvas-to-screen": "follow the camera",
    "command:webview:create": "open its panel",
    "command:secure-key-store:set": "save your token",
    "command:secure-key-store:delete": "remove your token",
};

/** What replacing a refused token gets the reader, by their task: a rebuild's line has Edit token beside it, and needs no more. */
const REPLACED: Record<Task, string> = { open: " Replace it to open this PR.", list: " Replace it to see your repositories. Public PRs still open from a link.", rebuild: "" };

/** A failed step's title, when its failure has none of its own. */
const STEP_FAILED: Record<StageKey, string> = { pr: "Couldn't read the PR", parser: "Download failed", files: "Reading failed", link: "Couldn't find the lines", pin: "Pinning failed" };

/** The title of a failed open's annotation when the parser itself failed, whatever the step. */
export const PARSER_FAILED = "Parser failed";

const SSO = "This organization uses SSO. Sign in with SSO on GitHub, then create a new token and replace this one.";

/** `in 12 minutes`, until a rate limit resets; `in a few minutes` when GitHub didn't say. */
const resetIn = (resetAt: number | null, now: number): string => {
    if (resetAt === null) return "in a few minutes";
    const minutes = Math.max(1, Math.ceil((resetAt - now) / 60_000));
    return `in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
};

const failure = (title: string, detail: string, fix?: Annotation["fix"]): Annotation => ({ title, detail, ...(fix ? { fix } : {}) });

/** What went wrong, in Drawdy's or the browser's words: as a sentence, its first letter upper-cased and its stop added. */
const wentWrong = (message: string): Annotation => {
    const said = upperFirst(message.trim());
    return failure("Something went wrong", said === "" || /[.!?]$/.test(said) ? said : `${said}.`);
};

/** A token without the Pull requests permission: a failed open, or the notice over the repositories it can't count PRs in. */
export const NO_PR_READ = failure("Token can't read PRs", "On GitHub, set your token's Pull requests permission to Read-only, then try again.", "retry-or-token");

/**
 * A GitHub failure. `access` is the GitHub token's state: signed out of Drawdy, a token saved on this device can't be
 * read, so the answer is to sign in, not to add one.
 */
const githubAnnotationOf = (github: GithubFailure, { now, access, step, task = "open" }: Telling): Annotation => {
    const signedOut = access?.state === "signed-out";
    const off = access?.state === "denied";
    // A token this device keeps that Drawdy won't hand over: signed out, or the key store turned off.
    const kept = (signedOut || off) && access.login !== null;
    const unlock = off ? "Turn on Drawdy's key store" : "Sign in to Drawdy";
    switch (github.kind) {
        case "rate-limited": {
            const later = `try again ${resetIn(github.resetAt, now)}`;
            if (github.token === "sent") return failure("GitHub rate limit reached", `Your token has used its ${count(HOURLY.token)} GitHub requests for this hour. ${upperFirst(later)}.`);
            const spent = `This network has used its ${HOURLY.none} requests for the hour.`;
            if (kept) return failure("GitHub rate limit reached", `${spent} ${unlock} to use your token, or ${later}.`);
            return failure("GitHub rate limit reached", `${spent} ${github.token === "refused" ? "Replace your token" : "Add a token"} for ${count(HOURLY.token)} an hour, or ${later}.`, "token");
        }
        case "not-found":
            // The refused token isn't sent again this session, so trying again finds the same 404.
            if (github.token === "refused") return failure("GitHub refused your token", `It may have expired or been revoked.${REPLACED[task]}`, "token-only");
            if (github.token === "sent") return failure("PR not found", "Check the link. If it's right, add this repository to your token on GitHub, or wait for the organization to approve the token.", "retry-or-token");
            if (kept && off) return failure(unlock, "Your GitHub token is kept there, and it's off for PR Blackboard.", "permission");
            if (kept) return failure(unlock, "Your GitHub token is kept in your Drawdy account. Then try again.");
            return failure("PR not found", `Check the link. If the repository is private, ${signedOut ? "sign in to Drawdy and " : ""}add a GitHub token that can read it.`, "token");
        case "no-access":
            // A fine-grained token is authorized for SSO as it is made: one made before signing in needs making again.
            if (github.sso) return failure("SSO sign-in needed", SSO, "token-only");
            // The PR read, its files refused: the token can read PRs but not Contents. Editing it on GitHub is enough.
            if (step === "files") return failure("Token can't read the files", "On GitHub, set your token's Contents permission to Read-only, then try again.", "retry-or-token");
            // The PR itself refused: Metadata always comes with access, so the token lacks Pull requests.
            return NO_PR_READ;
        case "network":
            return { ...failure("Can't reach GitHub", "Check your connection and try again."), offline: true };
        case "http":
            return failure(`GitHub error ${github.status}`, "Try again in a moment.");
        case "unreadable":
            return failure("Couldn't read GitHub's answer", "Try again in a moment.");
    }
};

export const permissionNeeded = (command: DriverCommand["type"]): Annotation => failure("Permission needed", `PR Blackboard can't ${DOING[command] ?? "do this"} without it.`, "permission");

export const annotationOf = (why: Failure, telling: Telling): Annotation => {
    if (isGithubFailure(why)) return githubAnnotationOf(why, telling);
    switch (why.kind) {
        case "refused":
            return why.type === "unauthorized" ? permissionNeeded(why.command) : wentWrong(why.message);
        case "in-words":
            return failure(why.title ?? (telling.step ? STEP_FAILED[telling.step] : "Couldn't open the PR"), why.message);
        case "unexpected":
            return wentWrong(why.message);
    }
};

/** Why the token's repositories, or a repository's PRs, couldn't be listed: as a failed open says it, but a repository GitHub can't find in a list's words. */
export const listAnnotationOf = (why: Failure, telling: Telling): Annotation => {
    if (why.kind === "not-found" && why.token === "sent")
        return failure("Repository not found", "Check the name. If it's right, add this repository to your token on GitHub, or wait for the organization to approve the token.", "retry-or-token");
    return annotationOf(why, { ...telling, task: "list" });
};

export const sentenceOf = ({ title, detail }: Annotation): string => (detail ? `${title}. ${detail}` : `${title}.`);

/** An annotation as the panel's error line, shown `on` the field, a list or the strip; Drawdy's refusal as a notice. */
export const lineOf = (why: Annotation, on: PanelError["on"]): PanelError => {
    const permission = why.fix === "permission";
    return { text: sentenceOf(why), on: permission ? "notice" : on, ...(why.fix ? { fix: permission ? "permission" : "token" } : {}), ...(why.offline ? { offline: true } : {}) };
};

/**
 * Why a rebuild failed, on the reading view's strip: "Couldn't rebuild", naming the PR when the reader is on another
 * board (`away`), then why. GitHub out of reach offers Try again, which rebuilds, but not from another board, where it
 * would rebuild the board on screen. A PR GitHub no longer has says so.
 */
export const rebuildFailureOf = (why: Failure, telling: Telling, away: string | null = null): PanelError => {
    const gone = why.kind === "not-found" && why.token !== "refused";
    const line: PanelError = gone ? { text: "GitHub can't find this PR any more.", on: "action" } : lineOf(annotationOf(why, { ...telling, task: "rebuild" }), "action");
    const retry = why.kind === "network" && away === null;
    return { ...line, text: `Couldn't rebuild${away ? ` ${away}` : ""}. ${line.text}`, ...(retry ? { fix: "rebuild" } : {}) };
};
