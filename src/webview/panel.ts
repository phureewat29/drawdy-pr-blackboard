import type { Example, PanelView, WebviewToDriver } from "../shared/protocol.ts";
import { createActions } from "./actions.ts";
import { arrive, type Effect } from "./arrive.ts";
import type { PanelContext } from "./context.ts";
import { h } from "./dom.ts";
import { listen } from "./events.ts";
import { createFocus } from "./focus.ts";
import { createRender } from "./render.ts";
import { INITIAL_UI } from "./ui.ts";

export const createPanel = (root: HTMLElement, post: (message: WebviewToDriver) => void, examples: readonly Example[]): { show: (view: PanelView) => void } => {
    const doc = root.ownerDocument;
    const screen = h("div", { id: "screen", class: "screen" });
    const status = h("p", { id: "status", class: "sr", role: "status", "aria-live": "polite" });
    root.replaceChildren(screen, status);
    const ctx: PanelContext = {
        root,
        doc,
        screen,
        status,
        state: { view: null, ui: INITIAL_UI, waiting: { saving: false, queued: null, rechecking: false, removing: false, loading: false, failure: false, arrivedWith: "none" } },
        copyKey: /Mac|iPhone|iPad/.test(doc.defaultView?.navigator.platform ?? "") ? "⌘C" : "Ctrl+C",
    };
    const focus = createFocus(ctx);
    const render = createRender(ctx, focus, examples);
    listen(ctx, focus, createActions(ctx, focus, render, post));

    const WHEN = { "in-panel": () => doc.hasFocus(), lost: () => !focus.shows(doc.activeElement) };

    const run = (effect: Effect) => {
        switch (effect.kind) {
            case "focus":
                if (!effect.when || WHEN[effect.when]()) effect.first.some(({ key, scroll }) => focus.focusOn(key, !scroll));
                return;
            case "select": {
                const input = focus.inputById(effect.id);
                input?.focus();
                return input?.select();
            }
            case "clear": {
                const input = focus.inputById(effect.id);
                if (input) input.value = "";
                return;
            }
            case "announce":
                return render.announce(effect.words);
            case "send":
                return post(effect.message);
        }
    };

    const show = (next: PanelView) => {
        const arrived = arrive(ctx.state, next);
        Object.assign(ctx.state, arrived.state);
        render.render();
        arrived.effects.forEach(run);
    };

    return { show };
};
