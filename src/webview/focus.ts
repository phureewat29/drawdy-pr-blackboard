import type { PanelContext } from "./context.ts";
import { PLACED } from "./dom.ts";

/** Focus before a patch, and what finds it again after. */
type Held = { el: HTMLElement; main: Element | null; key: string | undefined; list: Element | null; row: number; placed: boolean };

export type Focus = ReturnType<typeof createFocus>;

export const createFocus = ({ root, doc, screen, state }: PanelContext) => {
    const byId = (id: string) => {
        const el = doc.getElementById(id);
        return el && root.contains(el) ? el : null;
    };
    const inputById = (id: string) => {
        const el = byId(id);
        return el instanceof HTMLInputElement ? el : null;
    };
    const shows = (el: Element | null): el is HTMLElement => el instanceof HTMLElement && el.isConnected && el.closest("[hidden]") === null && !el.matches(":disabled");
    const find = (key: string) => byId(key) ?? [...root.querySelectorAll<HTMLElement>("[data-rove]")].find((el) => el.dataset.rove === key) ?? null;
    const place = (el: HTMLElement, preventScroll = true) => {
        el.setAttribute(PLACED, "");
        el.focus({ preventScroll });
    };
    const focusOn = (key: string, preventScroll = true): boolean => {
        const el = find(key);
        if (!shows(el)) return false;
        place(el, preventScroll);
        return true;
    };
    const toToolbar = () => ["next", "previous", "overview"].some((id) => focusOn(id));

    const hold = (): Held | null => {
        const el = doc.activeElement;
        if (!(el instanceof HTMLElement) || !root.contains(el)) return null;
        const list = el.closest("[data-list]");
        const row = [...(list?.querySelectorAll("[data-rove]") ?? [])].indexOf(el);
        return { el, main: screen.firstElementChild, key: el.id || el.dataset.rove, list, row, placed: el.hasAttribute(PLACED) };
    };

    /** Puts back focus a patch dropped, on the same screen only: a new screen's focus is `arrive`'s. */
    const keep = ({ el, main, key, list, row, placed }: Held) => {
        if ((el === doc.activeElement && shows(el)) || screen.firstElementChild !== main) return;
        const rows = list?.isConnected ? [...list.querySelectorAll<HTMLElement>("[data-rove]")] : [];
        const target = [el, key === undefined ? null : find(key), row < 0 ? null : (rows[row] ?? rows.at(-1) ?? null)].find(shows);
        if (target) return placed ? place(target) : target.focus({ preventScroll: true });
        if (state.view?.phase === "reading") toToolbar();
    };

    /** Down from the field: to the list's Tab stop. */
    const fromField = (by: 1 | -1): boolean => {
        const row = root.querySelector<HTMLElement>("[data-list] [data-rove][tabindex='0']");
        if (by === -1 || !row) return false;
        row.focus();
        return true;
    };

    const moveInList = (from: HTMLElement, by: 1 | -1): boolean => {
        if (from.id === "field") return fromField(by);
        const rows = [...(from.closest("[data-list]")?.querySelectorAll<HTMLElement>("[data-rove]") ?? [])];
        const at = rows.indexOf(from) + by;
        if (at < 0) return focusOn("field");
        rows[at]?.focus();
        return true;
    };

    // A list's one Tab stop follows focus through it.
    root.addEventListener("focusin", (e) => {
        const row = e.target instanceof HTMLElement ? e.target : null;
        const key = row?.dataset.rove;
        if (!row || !key || key === state.ui.rove) return;
        state.ui = { ...state.ui, rove: key };
        row.closest("[data-list]")?.querySelectorAll<HTMLElement>("[data-rove]").forEach((other) => other.setAttribute("tabindex", other.dataset.rove === key ? "0" : "-1"));
    });

    // Focus on another control clears the mark; a blur doesn't, so the window regaining focus keeps it.
    root.addEventListener("focusin", (e) => {
        root.querySelectorAll(`[${PLACED}]`).forEach((el) => {
            if (el !== e.target) el.removeAttribute(PLACED);
        });
    });

    return { byId, inputById, shows, place, focusOn, toToolbar, hold, keep, moveInList };
};
