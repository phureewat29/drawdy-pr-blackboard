import type { IconName } from "../lib/render/icons.ts";
import type { AccessView, Annotation, PanelError } from "../shared/protocol.ts";
import { act, button } from "./controls.ts";
import { cx, h, svg, type Child, type Props } from "./dom.ts";

/** Red for a failure, amber for a token state to act on, neutral for empty. */
export type Tone = "bad" | "warn" | "";

// One warning mark: the triangle is always the filled amber one.
const markOf = (mark: IconName, size: number) => (mark === "triangle-alert" ? warnMark() : svg(mark, size));

export const notice = (tone: Tone | "quiet", mark: IconName, body: Child, actions?: Child[]) =>
    h("div", { class: cx("notice", tone) }, markOf(mark, tone === "quiet" ? 14 : 16), h("div", {}, body, actions?.length ? h("div", { class: "acts", "data-key": "acts" }, actions) : null));

export const failureMark = (offline?: true): IconName => (offline ? "wifi-off" : "circle-x");

export const warnMark = () => svg("triangle-alert", 16, "warn-mark");
export const failMark = () => svg("circle-x", 16, "fail-mark");

export const annotation = (a: Annotation) => h("div", {}, h("p", { class: "at" }, a.title), a.detail && h("p", { class: "ad", "data-key": "detail" }, fixWords(a.detail, a.fix)));

/** A failure's actions in order: the first leads, lime, and takes focus on a failed open. */
const FIX_ORDER = {
    token: ["token", "retry"],
    "token-only": ["token"],
    "retry-or-token": ["retry", "token"],
    permission: ["retry"],
} as const satisfies Record<NonNullable<Annotation["fix"]>, readonly ("token" | "retry")[]>;

export const FIX_IDS = { retry: "retry", token: "fix-token" } as const;

export const fixOrder = (failure: Annotation): readonly ("token" | "retry")[] => (failure.fix ? FIX_ORDER[failure.fix] : ["retry"]);

export const fixActions = (failure: Annotation, access: AccessView, retry: Props, ids = false): HTMLElement[] =>
    fixOrder(failure).map((action, i) =>
        action === "token"
            ? button({ id: ids ? FIX_IDS.token : null, class: cx("btn", i === 0 && "primary"), ...act("token") }, TOKEN_WORDS[access.state])
            : button({ id: ids ? FIX_IDS.retry : null, class: cx("btn", i === 0 && "primary"), ...retry }, "Try again")
    );

// A saved token that falls short is edited on GitHub; a refused one is replaced.
const TOKEN_WORDS: Record<AccessView["state"], string> = { none: "Add token", saved: "Edit token", refused: "Replace token", "signed-out": "Add token", denied: "Add token" };

const menuPath = (path: string): Child[] => path.split(" › ").flatMap((step, i) => (i > 0 ? [" › ", h("span", { class: "nowrap" }, step)] : [h("span", { class: "nowrap" }, step)]));

// On a line of its own, so the path breaks only after a `›`, never after "Turn it on in".
const turnOn = (lead: string): Child[] => [`${lead} `, h("br"), "Turn it on in ", menuPath("Extensions › PR Blackboard › Manage permissions"), "."];

export const keyStoreWords = (): Child[] => turnOn("Your GitHub token is kept there, and it's off for PR Blackboard.");

export const fixWords = (words: string, fix: Annotation["fix"] | PanelError["fix"]): Child => (fix === "permission" ? turnOn(words) : words);

const STRIP_FIX: Record<NonNullable<PanelError["fix"]>, (access: AccessView) => Child> = {
    token: (access) => button({ class: "btn primary", ...act("token") }, TOKEN_WORDS[access.state]),
    // A rebuild out of reach of GitHub runs again from here, asking first as Rebuild does.
    rebuild: () => button({ id: "rebuild-again", class: "btn primary", ...act("rebuild") }, "Try again"),
    permission: () => null,
};

/** Why the reader's last action failed, under the header: amber when Drawdy refused a command, else red. */
export const errorStrip = (error: PanelError, access: AccessView) => {
    const refused = error.on === "notice";
    const fix = error.fix && STRIP_FIX[error.fix](access);
    return h(
        "div",
        { class: cx("strip", refused ? "warn" : "bad"), "data-key": "strip", role: "alert" },
        markOf(refused ? "triangle-alert" : failureMark(error.offline), 16),
        h("div", { class: "grow" }, h("p", {}, fixWords(error.text, error.fix)), fix && h("div", { class: "acts", "data-key": "acts" }, fix)),
        button({ class: "icon-btn", "aria-label": "Dismiss", "data-tip": "Dismiss", ...act("dismiss") }, svg("x", 14))
    );
};
