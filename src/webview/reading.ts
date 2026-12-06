import { count } from "../lib/core/text.ts";
import type { CodeCard, PrCardView, ReadingView } from "../shared/protocol.ts";
import { act, button, confirm, header, where } from "./controls.ts";
import { cx, h, html, keyed, svg, type Child } from "./dom.ts";
import { notesKey } from "./loading.ts";
import { errorStrip, notice } from "./notices.ts";
import { backTo, prBlock, PRIVATE_NOTICE, splitTag, warnings } from "./pr.ts";
import { errorShown, type Control, type Ui } from "./ui.ts";

// Each question in two lines, each short enough to fit beside ✓ and ✗.
const CONFIRMS: Record<Control, { yes: string; lines: (view: ReadingView) => [string, string] | null }> = {
    rebuild: {
        yes: "Rebuild",
        lines: ({ rebuildCost: cost }) => cost && [`Rebuild reads ${count(cost.files)} files.`, `Use ${count(cost.requests)} of the hour's ${count(cost.limit)} requests?`],
    },
    clear: {
        yes: "Clear board",
        lines: ({ cards }) => [cards === 1 ? "Clear this PR's card?" : `Clear this PR's ${count(cards)} cards and lines?`, "Your notes stay."],
    },
};

export const readingScreen = (view: ReadingView, ui: Ui): Child[] => {
    const [repo, number] = splitTag(view.shortRef);
    const busy = view.rebuilding !== null;
    const boardButton = (control: Control, label: string, tip: string, mark: "refresh-cw" | "brush-cleaning") =>
        button(
            { id: control, class: cx("icon-btn", ui.asking?.control === control && "pressed"), "aria-label": label, "data-tip": tip, disabled: busy || ui.asking?.control === control || ui.pressed === control, ...act(control) },
            svg(mark, 16)
        );
    return [
        header(backTo(view.parent), where(repo, view.private, number), boardButton("rebuild", "Rebuild", "Rebuild from GitHub", "refresh-cw"), boardButton("clear", "Clear board", "Clear this board", "brush-cleaning")),
        strip(view, ui),
        h(
            "div",
            { class: "rbody scroll", "data-key": `body:${view.current}:${view.card?.kind === "code" ? view.card.pin : (view.card?.kind ?? "")}` },
            keyed("pr", prBlock(view.pr)),
            content(view, ui)
        ),
        toolbar(view),
    ];
};

const strip = (view: ReadingView, ui: Ui) => {
    const lines = ui.asking && CONFIRMS[ui.asking.control].lines(view);
    if (ui.asking && lines) return h("div", { class: "strip", "data-key": "strip" }, confirm(lines, { label: CONFIRMS[ui.asking.control].yes, act: "yes" }, { label: "Cancel", act: "no" }, { yes: "ask-yes", no: "ask-no" }));
    if (view.rebuilding) return h("div", { class: "strip busy", "data-key": "strip", role: "status" }, svg("loader-circle", 16, "spin"), h("span", {}, `Rebuilding · ${view.rebuilding}`));
    const error = errorShown(view, ui);
    return error && errorStrip(error, view.access);
};

const content = (view: ReadingView, ui: Ui): Child => {
    if (view.card?.kind === "pr") return prCard(view, view.card, ui);
    if (view.card) return codeCard(view.card);
    return h(
        "div",
        { class: "cardbody" },
        h("div", { class: "fresh" }, h("h2", {}, "The board is ready"), h("p", {}, "Step through it with Next or →: the overview, the description, then each card. Or click a card on the board to read it here.")),
        warnings("pr-warnings", view.warnings, ui.notes[notesKey("pr", view.shortRef)] ?? false)
    );
};

const prCard = (view: ReadingView, card: PrCardView, ui: Ui) =>
    h(
        "div",
        { class: "cardbody" },
        view.private && keyed("private", notice("quiet", "lock", h("span", {}, PRIVATE_NOTICE))),
        warnings("pr-warnings", view.warnings, ui.notes[notesKey("pr", view.shortRef)] ?? false),
        card.description === null ? h("p", { id: "pr-body", class: "none" }, "No description provided.") : html(h("div", { id: "pr-body", class: "md" }), card.description)
    );

/** Lets long names and paths wrap at camel humps and after slashes. */
const breakable = (text: string): Child[] =>
    text
        .replace(/([a-z0-9])(?=[A-Z])/g, "$1\u0000")
        .replace(/\//g, "/\u0000")
        .split("\u0000")
        .flatMap((part, i) => (i > 0 ? [h("wbr"), part] : [part]));

const codeCard = (card: CodeCard) =>
    h(
        "div",
        { class: "codecard" },
        h(
            "div",
            { class: "cardhead" },
            h("p", { id: "name", class: "cardname" }, h("span", {}, breakable(card.name)), card.status && h("span", { class: `chip ${card.status}`, "data-key": "chip" }, card.status)),
            card.canReadAll && button({ id: "read-all", class: "btn", ...act("read-all") }, "Read all")
        ),
        // No-break spaces keep `· 411–471` on the line with the path's end.
        h("p", { id: "path", class: "path" }, breakable(card.where.replace(/ · /g, " · "))),
        card.links.length > 0 &&
            h(
                "div",
                { id: "links", class: "links" },
                card.links.flatMap((kind) =>
                    kind.chips.flatMap((chip, i) => [
                        h("span", { class: "kind" }, i === 0 ? kind.word : ""),
                        button({ class: "link", style: chip.colour === null ? null : `color: var(--string-${chip.colour})`, ...act("follow", chip.link) }, breakable(chip.name)),
                    ])
                )
            )
    );

const toolbar = (view: ReadingView) => {
    const stepButton = (id: "overview" | "description", words: string, at: number) =>
        button({ id, class: cx("tbtn", view.current === at && "on"), "aria-current": view.current === at ? "step" : null, ...act(id) }, words);
    return h(
        "nav",
        { class: "tools", "aria-label": "Steps" },
        stepButton("overview", "Overview", 0),
        stepButton("description", "Description", 1),
        h("span", { class: "grow" }),
        button({ id: "previous", class: "btn square", "aria-label": "Previous card", "data-tip": "Previous (←)", disabled: !view.hasPrevious, ...act("previous") }, svg("chevron-left", 16)),
        h("span", { id: "position", class: "pos", "aria-live": "polite" }, view.current === null ? `– / ${view.total}` : [h("b", {}, String(view.current + 1)), ` / ${view.total}`]),
        button({ id: "next", class: "btn square next", "aria-label": "Next card", "data-tip": "Next (→)", disabled: !view.hasNext, ...act("next") }, svg("chevron-right", 16))
    );
};
