import type { IconName } from "../lib/render/icons.ts";
import { count } from "../lib/core/text.ts";
import type { LoadingView, LoadStage, StageRow, StageState } from "../shared/protocol.ts";
import { range } from "../vendor/es-toolkit.ts";
import { act, header, sr, where } from "./controls.ts";
import { h, keyed, kept, svg, type Child } from "./dom.ts";
import { annotation, errorStrip, failMark, fixActions, notice } from "./notices.ts";
import { backTo, prBlock, PRIVATE_NOTICE, splitTag, warnings } from "./pr.ts";
import { errorShown, type Ui } from "./ui.ts";

const STEP_MARKS: Record<StageState, [IconName, string]> = {
    todo: ["circle", ""],
    active: ["loader-circle", "spin"],
    done: ["circle-check", ""],
    warning: ["triangle-alert", "warn-mark"],
    failed: ["circle-x", ""],
};
const STATE_WORDS: Record<StageState, string> = { todo: "to do", active: "under way", done: "done", warning: "done, with a warning", failed: "failed" };

// Lighter, and still: only the step's mark turns.
const ROW_MARKS: Record<StageState, IconName> = { todo: "circle", active: "circle-dot", done: "check", warning: "triangle-alert", failed: "x" };

/** Keys a PR's warnings fold by where it shows: open at first while loading, shut at first on the PR card. */
export const notesKey = (where: "load" | "pr", shortRef: string) => `${where}:${shortRef}`;

export const loadingScreen = (view: LoadingView, ui: Ui): Child[] => {
    const { failure } = view;
    const shown = errorShown(view, ui);
    const [repo, number] = splitTag(view.shortRef);
    const notes = notesKey("load", view.shortRef);
    return [
        header(failure ? backTo(view.parent) : "Cancel and go back", where(repo, view.private, number)),
        shown && errorStrip(shown, view.access),
        h(
            "div",
            { class: "load scroll" },
            view.pr && keyed("pr", prBlock(view.pr, true)),
            // A failed open's steps that never ran are gone: the failure says why, and its actions sit under it.
            h("ol", { class: "steps", role: "list", "aria-label": "Steps" }, (failure ? view.loading.filter((s) => s.state !== "todo") : view.loading).map(step)),
            warnings("load-warnings", view.warnings, ui.notes[notes] ?? true),
            failure &&
                h(
                    "div",
                    { class: "fail-block", "data-key": "failure" },
                    h("div", { class: "failure", role: "alert" }, failMark(), annotation(failure)),
                    h("div", { class: "fail-acts" }, fixActions(failure, view.access, act("open", view.shortRef), true))
                ),
            // No card is pinned from a failed open: what a private board means no longer applies.
            view.private && !failure && keyed("private", notice("quiet", "lock", h("span", {}, PRIVATE_NOTICE)))
        ),
        h("p", { class: "sr", "aria-live": "polite" }, view.loading.filter((s) => s.state === "active").map((s) => s.label).join(", ")),
    ];
};

const step = (s: LoadStage) => {
    const [mark, className] = STEP_MARKS[s.state];
    const rows: (StageRow | { more: number })[] = [...(s.rows ?? []), ...(s.more ? [{ more: s.more }] : [])];
    return h(
        "li",
        { class: s.state, "data-key": s.key },
        svg(mark, 16, className),
        h("span", { class: "words" }, s.label, s.note && h("span", { class: "note", "data-key": "note" }, ` · ${s.note}`), sr(`, ${STATE_WORDS[s.state]}`)),
        h("span", { class: "t-meta" }, s.meta ?? ""),
        rows.length > 0 && h("ul", { class: "subrows", "data-key": "rows", role: "list" }, rows.map(subrow))
    );
};

const subrow = (r: StageRow | { more: number }) => {
    if ("more" in r) return h("li", { class: "more", "data-key": "more" }, `and ${count(r.more)} more`);
    return h("li", { class: r.state, "data-key": r.label }, svg(ROW_MARKS[r.state], 12), r.file ? file(r.label) : h("span", {}, r.label), sr(`, ${STATE_WORDS[r.state]}`));
};

const file = (path: string) => {
    const cut = path.lastIndexOf("/") + 1;
    return kept(h("span", { class: "file", title: path }, h("bdi", {}, cut > 0 && h("span", { class: "dir", "data-key": "dir" }, path.slice(0, cut)), path.slice(cut))), path);
};

/** The words a path shows in `room` characters: as many of its last folders as fit, else the name's end. */
const cutPath = (folders: readonly string[], name: string, room: number, hasDir: boolean) => {
    const keep = range(folders.length, 0, -1).find((n) => 3 + folders.slice(-n).join("/").length + name.length <= room) ?? 0;
    if (keep === 0 && name.length + (hasDir ? 2 : 0) > room) return { dir: "", name: `…${name.slice(-Math.max(1, room - 1))}` };
    return { dir: keep > 0 ? `…/${folders.slice(-keep).join("/")}/` : "…/", name };
};

/** At most this many characters more come off when the first cut still overflows. */
const RETRIES = 4;

/**
 * Cuts a path too long for its row at its start, `…/components/App.tsx`. Paths are monospace, so the room is a count of
 * characters. Without layout, as in a test's document, the path stays.
 */
export const fitPath = (file: HTMLElement) => {
    const over = () => file.scrollWidth > file.clientWidth;
    const shown = file.firstElementChild?.lastChild;
    if (!over() || !shown) return;
    const dir = file.querySelector(".dir");
    const path = dir?.textContent ?? "";
    const name = shown.textContent ?? "";
    const folders = path.split("/").filter(Boolean);
    const fit = (room: number, tries: number) => {
        const cut = cutPath(folders, name, room, dir !== null);
        if (dir) dir.textContent = cut.dir;
        shown.textContent = cut.name;
        if (tries < RETRIES && over()) fit(room - 1, tries + 1);
    };
    fit(Math.floor(file.clientWidth / (file.scrollWidth / (path.length + name.length))), 0);
};
