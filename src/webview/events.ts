import type { PanelView } from "../shared/protocol.ts";
import type { Actions } from "./actions.ts";
import type { PanelContext } from "./context.ts";
import { PLACED } from "./dom.ts";
import type { Focus } from "./focus.ts";
import { opensAny } from "./start.ts";
import { tokenShape } from "./token.ts";
import { readTyped } from "./typed.ts";
import { fieldText, forScreen, type Act, type PerScreen } from "./ui.ts";

const STEPS = new Map<string, "next" | "previous">([
    ["ArrowRight", "next"],
    ["ArrowLeft", "previous"],
]);
const MOVES = new Map<string, 1 | -1>([
    ["ArrowDown", 1],
    ["ArrowUp", -1],
]);
/** Controls that leave the screen: focus comes back to them when it returns. */
const LEAVES = new Set<Act>(["open", "repo", "token"]);
/** Controls that keep an open confirm: every other one dismisses it. */
const KEEPS = new Set<Act>(["rebuild", "clear", "yes", "no"]);

const controlOf = (root: HTMLElement, target: EventTarget | null) => {
    const el = target instanceof Element ? target.closest<HTMLElement>("[data-act]") : null;
    return el && root.contains(el) && !el.matches(":disabled") && el.getAttribute("aria-disabled") !== "true" ? el : null;
};

export const listen = ({ root, doc, state }: PanelContext, focus: Focus, actions: Actions) => {
    const { ACTIONS, isAct, send, setField, open, saveToken, dismiss, showGuide, replace, removeNo } = actions;

    root.addEventListener("click", (e) => {
        const el = controlOf(root, e.target);
        const name = el?.dataset.act;
        if (!el || !isAct(name)) return;
        if (!KEEPS.has(name)) dismiss();
        // A pressed control's tooltip waits for the reader's next focus; Copy's says what happened.
        if (name !== "copy" && el.hasAttribute("data-tip")) el.setAttribute(PLACED, "");
        const phase = state.view?.phase;
        if (LEAVES.has(name) && phase) state.ui = { ...state.ui, openers: { ...state.ui.openers, [phase]: el.dataset.rove ?? el.id } };
        ACTIONS[name](el.dataset.arg ?? "", el);
    });

    // A question shifts what lies under the pointer: a double click's second press would select it and take focus off ✗.
    root.addEventListener("mousedown", (e) => {
        if (e.detail > 1 && state.ui.asking) e.preventDefault();
    });

    root.addEventListener("input", (e) => {
        if (e.target instanceof HTMLInputElement && e.target.id === "field") setField(e.target.value);
    });

    // Read once the paste lands: a PR link opens at once; with no list to find in, anything pasted does.
    root.addEventListener("paste", (e) => {
        const input = e.target instanceof HTMLInputElement ? e.target : null;
        if (input?.id === "token-input") return void setTimeout(saveToken);
        if (input?.id !== "field") return;
        setTimeout(() => {
            if (readTyped(input.value).kind === "pr" || (state.view && opensAny(state.view))) open(input.value);
        });
    });

    const ESCAPE: PerScreen<void> = {
        start: () => setField(""),
        repo: () => (state.ui.filter ? setField("") : send({ type: "back" })),
        token: (view) => {
            const { removing, replacing } = tokenShape(view, state.ui);
            if (state.ui.token.guide) return showGuide(false);
            if (removing) return removeNo();
            if (replacing) return replace();
            send({ type: "back" });
        },
        loading: (view) => {
            if (view.failure) send({ type: "back" });
        },
        reading: () => (state.ui.asking ? dismiss(true) : send({ type: "close" })),
    };

    const enter = (view: PanelView) => {
        const row = root.querySelector<HTMLElement>("[data-enter]");
        if (row) return row.click();
        if (opensAny(view)) open(fieldText(view, state.ui));
    };

    doc.addEventListener("keydown", (e) => {
        const { view } = state;
        // A key that commits an input method's composition is the input method's, not the panel's.
        if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey || !view || !root.isConnected) return;
        const target = e.target instanceof HTMLElement ? e.target : null;
        if (e.key === "Escape") {
            e.preventDefault();
            return forScreen(ESCAPE, view.phase, view);
        }
        const by = MOVES.get(e.key);
        if (target && by && (target.id === "field" || target.dataset.rove) && focus.moveInList(target, by)) return e.preventDefault();
        if (e.key === "Enter" && target?.id === "field") return enter(view);
        if (e.key === "Enter" && target?.id === "token-input") return saveToken();
        const step = STEPS.get(e.key);
        // In the body, ← and → scroll what has focus: a wide code block or table, sideways.
        if (view.phase !== "reading" || !step || target?.closest(".scroll")) return;
        e.preventDefault();
        dismiss();
        send({ type: step });
    });
};
