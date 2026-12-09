import type { WebviewToDriver } from "../shared/protocol.ts";
import { attempt } from "../vendor/es-toolkit.ts";
import type { PanelContext, Waiting } from "./context.ts";
import type { Focus } from "./focus.ts";
import { notesKey } from "./loading.ts";
import type { Render } from "./render.ts";
import type { Act, Control, Ui } from "./ui.ts";

const LISTS = ["repos", "open", "closed"] as const;

export type Actions = ReturnType<typeof createActions>;

export const createActions = ({ doc, state, copyKey }: PanelContext, focus: Focus, { update, announce }: Render, send: (message: WebviewToDriver) => void) => {
    const { focusOn } = focus;

    const wait = (change: Partial<Waiting>) => {
        state.waiting = { ...state.waiting, ...change };
    };

    // Typing hides the field's error; a list's error stays until the next view.
    const setField = (text: string) => {
        const { view, ui } = state;
        update({ ...(view?.phase === "repo" ? { filter: text } : { text }), rove: null, dismissed: view?.error?.on === "field" ? view.error.text : ui.dismissed });
    };

    const open = (url: string) => {
        if (!url.trim()) return;
        state.ui = { ...state.ui, dismissed: null };
        send({ type: "open", url: url.trim() });
    };

    const saveToken = () => {
        const busy = state.view?.access.busy;
        const token = focus.inputById("token-input")?.value ?? "";
        if (busy === "loading") return wait({ queued: token });
        if (busy) return;
        wait({ saving: true });
        send({ type: "save-token", token });
    };

    // Focus goes to ✗, the safe answer to a question that removes or costs something.
    const ask = (control: Control, from: HTMLElement) => {
        const view = state.view;
        if (view?.phase !== "reading") return;
        update({ asking: { control, on: view.shortRef, from: from.id } });
        focusOn("ask-no");
    };

    const dismiss = (refocus = false) => {
        const { asking } = state.ui;
        if (!asking) return;
        const focused = Boolean(doc.activeElement?.closest(".strip"));
        update({ asking: null });
        if (refocus || focused) focusOn(asking.from);
    };

    const go = () => {
        const asked = state.ui.asking?.control;
        if (!asked) return;
        update({ asking: null, pressed: asked, focusField: asked === "clear" });
        if (asked === "rebuild") focus.toToolbar();
        send({ type: asked });
    };

    const tokenUi = (change: Partial<Ui["token"]>) => update({ token: { ...state.ui.token, ...change } });

    const showGuide = (open: boolean) => {
        update({ token: { ...state.ui.token, guide: open }, enter: open ? "deeper" : "back" });
        focusOn(open ? "topic-create" : "guide-open", !open);
    };

    const toggleNotes = (at: string) => {
        const view = state.view;
        if (view?.phase !== "loading" && view?.phase !== "reading") return;
        const key = notesKey(at === "load-warnings" ? "load" : "pr", view.shortRef);
        update({ notes: { ...state.ui.notes, [key]: !(state.ui.notes[key] ?? at === "load-warnings") } });
    };

    // Drawdy's panel has no clipboard permission: the copy command on a hidden field, else the link left selected.
    const copy = (button: HTMLElement, url: string) => {
        const area = Object.assign(doc.createElement("textarea"), { value: url, readOnly: true });
        area.className = "offscreen";
        doc.body.append(area);
        area.select();
        const [, copied] = attempt(() => doc.execCommand("copy"));
        area.remove();
        button.focus({ preventScroll: true });
        clearTimeout(state.ui.copied?.ends);
        update({ copied: { id: button.id, done: copied === true, ends: setTimeout(() => update({ copied: null }), 1600) } });
        if (copied === true) return announce("Link copied.");
        const shown = button.previousElementSibling;
        if (shown) doc.getSelection()?.selectAllChildren(shown);
        announce(`Link selected. Press ${copyKey} to copy.`);
    };

    const replace = () => {
        const replacing = !state.ui.token.replacing;
        const input = focus.inputById("token-input");
        if (!replacing && input) input.value = "";
        tokenUi({ replacing });
        focusOn(replacing ? "token-input" : "replace");
    };

    const removeNo = () => {
        tokenUi({ removing: false });
        focusOn("remove");
    };

    const ACTIONS: Record<Act, (arg: string, el: HTMLElement) => void> = {
        open,
        repo: (arg) => {
            const [owner, name] = arg.split("/");
            send({ type: "repo", owner, name });
        },
        more: (arg) => {
            const list = LISTS.find((l) => l === arg);
            if (list) send({ type: "more", list });
        },
        reload: () => {
            if (state.view?.access.busy === "loading") return;
            wait({ rechecking: state.view?.phase === "token" });
            send({ type: "reload" });
        },
        token: () => send({ type: "token" }),
        back: () => (state.view?.phase === "token" && state.ui.token.guide ? showGuide(false) : send({ type: "back" })),
        "clear-field": () => {
            setField("");
            focusOn("field");
        },
        dismiss: () => update({ dismissed: state.view?.error?.text ?? null }),
        copy: (arg, el) => copy(el, arg),
        notes: toggleNotes,
        guide: () => showGuide(true),
        topic: (id) => {
            const { topics } = state.ui.token;
            tokenUi({ topics: topics.includes(id) ? topics.filter((t) => t !== id) : [...topics, id] });
        },
        save: saveToken,
        replace,
        steps: () => tokenUi({ steps: !state.ui.token.steps }),
        remove: () => {
            tokenUi({ removing: true });
            focusOn("remove-no");
        },
        "remove-no": removeNo,
        "remove-yes": () => {
            wait({ removing: true });
            tokenUi({ removing: false });
            focusOn("remove");
            send({ type: "remove-token" });
        },
        rebuild: (_, el) => {
            if (state.view?.phase === "reading" && state.view.rebuildCost) return ask("rebuild", el);
            update({ pressed: "rebuild" });
            send({ type: "rebuild" });
        },
        clear: (_, el) => ask("clear", el),
        yes: go,
        no: () => dismiss(true),
        overview: () => send({ type: "overview" }),
        description: () => send({ type: "description" }),
        previous: () => send({ type: "previous" }),
        next: () => send({ type: "next" }),
        "view-file": () => send({ type: "view-file" }),
        follow: (link) => send({ type: "follow", link }),
    };

    const isAct = (name: string | undefined): name is Act => name !== undefined && Object.hasOwn(ACTIONS, name);

    return { ACTIONS, isAct, send, setField, open, saveToken, dismiss, showGuide, replace, removeNo };
};
