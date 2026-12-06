import type { Example } from "../shared/protocol.ts";
import type { PanelContext } from "./context.ts";
import { cx, h, patch, type Child } from "./dom.ts";
import type { Focus } from "./focus.ts";
import { fitPath, loadingScreen } from "./loading.ts";
import { readingScreen } from "./reading.ts";
import { repoScreen } from "./repo.ts";
import { startScreen } from "./start.ts";
import { tokenScreen } from "./token.ts";
import { fieldText, forScreen, repoKey, type PerScreen, type Ui } from "./ui.ts";

const SCREENS: PerScreen<Child[], [Ui, readonly Example[]]> = {
    start: startScreen,
    repo: repoScreen,
    token: tokenScreen,
    loading: loadingScreen,
    reading: readingScreen,
};

const markTabStops = (tree: Element, rove: string | null) =>
    tree.querySelectorAll("[data-list]").forEach((list) => {
        const rows = [...list.querySelectorAll<HTMLElement>("[data-rove]")];
        (rows.find((row) => row.dataset.rove === rove) ?? rows[0])?.setAttribute("tabindex", "0");
    });

const markCopied = (tree: Element, copied: Ui["copied"], copyKey: string) => {
    if (!copied) return;
    const pressed = tree.querySelector(`[id="${copied.id}"]`);
    if (!pressed) return;
    if (!copied.done) return pressed.setAttribute("data-tip", `Press ${copyKey} to copy`);
    pressed.classList.add("done");
    pressed.removeAttribute("data-tip");
};

export type Render = ReturnType<typeof createRender>;

export const createRender = ({ root, screen, status, state, copyKey }: PanelContext, focus: Focus, examples: readonly Example[]) => {
    const fitted = new WeakSet<Element>();

    const render = () => {
        const { view, ui } = state;
        if (!view) return;
        // A new key builds the screen anew, scrolled to its top: another screen, repository, or the token's guide.
        const key = [view.phase, repoKey(view), view.phase === "token" && ui.token.guide && "guide"].filter(Boolean).join(":");
        const next = h("div", { id: "screen", class: "screen" }, h("main", { class: cx("view", ui.enter && `enter-${ui.enter}`), "data-key": key }, forScreen(SCREENS, view.phase, view, ui, examples)));
        markTabStops(next, ui.rove);
        markCopied(next, ui.copied, copyKey);
        const held = focus.hold();
        patch(screen, next);
        const field = focus.inputById("field");
        if (field && field.value !== fieldText(view, ui)) field.value = fieldText(view, ui);
        [...root.querySelectorAll<HTMLElement>(".file")]
            .filter((file) => !fitted.has(file))
            .forEach((file) => {
                fitted.add(file);
                fitPath(file);
            });
        if (held) focus.keep(held);
    };

    const update = (change: Partial<Ui>) => {
        state.ui = { ...state.ui, ...change };
        render();
    };

    // Emptied first, so the same words are announced again.
    const announce = (words: string) => {
        status.textContent = "";
        setTimeout(() => (status.textContent = words));
    };

    return { render, update, announce };
};
