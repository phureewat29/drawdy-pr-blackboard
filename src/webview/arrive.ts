import type { PanelView, WebviewToDriver } from "../shared/protocol.ts";
import { omit } from "../vendor/es-toolkit.ts";
import type { PanelState, Waiting } from "./context.ts";
import { FIX_IDS, fixOrder } from "./notices.ts";
import { tokenShape } from "./token.ts";
import { repoKey, TOKEN_START, type Phase, type Ui } from "./ui.ts";

/** An id, or a list row's `data-rove`; `scroll` brings it into view. */
type Target = { key: string; scroll: boolean };

/**
 * Run in order once the view is drawn: a later focus wins. `when`: `in-panel` while the reader is in the panel, `lost`
 * while nothing that shows has focus.
 */
export type Effect =
    | { kind: "focus"; first: readonly Target[]; when?: "in-panel" | "lost" }
    | { kind: "select"; id: string }
    | { kind: "clear"; id: string }
    | { kind: "announce"; words: string }
    | { kind: "send"; message: WebviewToDriver };

type Focus = Extract<Effect, { kind: "focus" }>;
type Answered = { checked: boolean; loaded: boolean; settled: boolean };

const focus = (...keys: string[]): Focus => ({ kind: "focus", first: keys.map((key) => ({ key, scroll: false })) });
const announce = (words: string): Effect => ({ kind: "announce", words });

const TOKEN_FOCUS = ["token-input", "recheck", "replace", "back"];
const FIRST: Record<Phase, readonly string[]> = { start: ["field"], repo: ["field"], token: TOKEN_FOCUS, loading: [], reading: ["next"] };
const DEPTH: Record<Phase, number> = { start: 0, repo: 1, token: 1, loading: 2, reading: 2 };

const enterOf = (prev: PanelView | null, next: PanelView): Ui["enter"] => {
    if (!prev) return null;
    const step = DEPTH[next.phase] - DEPTH[prev.phase];
    if (step === 0) return null;
    return step > 0 ? "deeper" : "back";
};

const arriveUi = (ui: Ui, prev: PanelView | null, next: PanelView, moved: boolean): Ui => {
    const opened = prev?.phase === "loading" && next.phase === "reading" && !next.error;
    const repo = repoKey(next);
    return {
        ...ui,
        // Opening something clears the field; a failed open comes back to the start view with the link kept.
        text: opened ? "" : ui.text,
        filter: repo && repo !== ui.filterOf ? "" : ui.filter,
        filterOf: repo ?? ui.filterOf,
        dismissed: next.error?.text === ui.dismissed ? ui.dismissed : null,
        rove: moved ? (ui.openers[next.phase] ?? null) : ui.rove,
        asking: ui.asking && next.phase === "reading" && !next.rebuilding && ui.asking.on === next.shortRef ? ui.asking : null,
        pressed: null,
        // A Clear that failed comes back to the same screen with its error: no field waits for focus.
        focusField: ui.focusField && (moved || !next.error),
        enter: moved ? enterOf(prev, next) : ui.enter,
        token: moved && next.phase === "token" ? TOKEN_START : ui.token,
    };
};

/** What the token's state answers of the requests the panel waits on. */
const answer = (ui: Ui, before: Waiting, intoToken: boolean, next: PanelView) => {
    const waiting: Waiting = intoToken ? { ...before, arrivedWith: next.access.state, loading: false, queued: null, rechecking: false, removing: false } : before;
    const { state: token, busy, error } = next.access;
    const idle = busy === null;
    const answered: Answered = { checked: waiting.saving && idle, loaded: waiting.loading && idle, settled: waiting.removing && idle };
    return {
        answered,
        waiting: { ...waiting, saving: waiting.saving && !answered.checked, removing: waiting.removing && !answered.settled, loading: busy === "loading" },
        ui: {
            ...ui,
            token: { ...ui.token, removed: token === "none" && (ui.token.removed || answered.settled), replacing: ui.token.replacing && !(answered.checked && !error) && !answered.settled },
            // Saved with nothing to resume: the start view's field takes focus as the repositories load.
            focusField: ui.focusField || (answered.checked && !error && next.phase === "start"),
        },
    };
};

/** A failed open's first action takes focus once; a new screen, its waiting field, the control left by, or its first. */
const land = (ui: Ui, waiting: Waiting, moved: boolean, next: PanelView) => {
    const failure = next.phase === "loading" ? next.failure : null;
    // Only while the reader is in the panel: focus never leaves the canvas for it.
    const fresh: Effect[] = failure && !waiting.failure ? [{ ...focus(FIX_IDS[fixOrder(failure)[0]]), when: "in-panel" }] : [];
    const latched = { ...waiting, failure: failure !== null };
    if (!moved) return { ui, waiting: latched, effects: fresh };
    const opener = ui.openers[next.phase];
    const field = ui.focusField && (next.phase === "start" || next.phase === "repo");
    const landed = { ...ui, openers: omit(ui.openers, [next.phase]), focusField: ui.focusField && !field };
    if (field) return { ui: landed, waiting: latched, effects: [...fresh, focus("field")] };
    // The screen comes back scrolled to its top: the opener scrolls into view.
    const first: Target[] = [...(opener ? [{ key: opener, scroll: true }] : []), ...(failure ? [] : FIRST[next.phase].map((key) => ({ key, scroll: false })))];
    const arrival: Effect[] = first.length > 0 ? [{ kind: "focus", first }] : [];
    return { ui: landed, waiting: latched, effects: [...fresh, ...arrival] };
};

const savedWords = (login: string | null) => (login ? `Token saved for @${login}.` : "Token saved.");

const tokenSettled = (next: PanelView, { checked, settled }: Answered): Effect[] => {
    const { state: token, login, error } = next.access;
    if (settled && token === "none") return [announce("Token removed from Drawdy."), focus("token-input")];
    if (settled) return [focus("remove")];
    if (!checked) return [];
    if (error) return [{ kind: "select", id: "token-input" }];
    return [{ kind: "clear", id: "token-input" }, announce(savedWords(login)), focus("replace", "back")];
};

/** Once the token's state answers: a queued save goes, what was answered is said, and focus moves on. */
const follow = (next: PanelView, ui: Ui, waiting: Waiting, answered: Answered): { waiting: Waiting; effects: Effect[] } => {
    const { state: token, login, busy, error } = next.access;
    if (answered.checked && !error && next.phase !== "token") return { waiting, effects: [announce(next.phase === "start" ? `${savedWords(login)} Loading your repositories.` : savedWords(login))] };
    if (next.phase !== "token") return { waiting, effects: [] };
    if (waiting.queued !== null && busy === null) return { waiting: { ...waiting, queued: null, saving: true }, effects: [{ kind: "send", message: { type: "save-token", token: waiting.queued } }] };
    if (waiting.rechecking && busy === null) {
        const still = announce(token === "signed-out" ? "Still signed out of Drawdy." : "The key store is still off.");
        return { waiting: { ...waiting, rechecking: false }, effects: [tokenShape(next, ui).blocked ? still : focus(...TOKEN_FOCUS)] };
    }
    // A token saved on another device is announced; focus on what the store hid moves on.
    const found: Effect[] = answered.loaded ? [...(waiting.arrivedWith !== "saved" && token === "saved" && login ? [announce(`Found your token for @${login}.`)] : []), { ...focus(...TOKEN_FOCUS), when: "lost" }] : [];
    return { waiting, effects: [...found, ...tokenSettled(next, answered)] };
};

/** A view arrives: the panel's state after it, and what to do once it is drawn. `state.view` is the view it replaces. */
export const arrive = (state: PanelState, next: PanelView): { state: PanelState; effects: Effect[] } => {
    const prev = state.view;
    const moved = prev?.phase !== next.phase;
    const answered = answer(arriveUi(state.ui, prev, next, moved), state.waiting, moved && next.phase === "token", next);
    const landed = land(answered.ui, answered.waiting, moved, next);
    const followed = follow(next, landed.ui, landed.waiting, answered.answered);
    return { state: { view: next, ui: landed.ui, waiting: followed.waiting }, effects: [...landed.effects, ...followed.effects] };
};
