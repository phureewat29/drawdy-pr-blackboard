import type { IconName } from "../lib/render/icons.ts";
import { count } from "../lib/core/text.ts";
import type { Page, PanelError } from "../shared/protocol.ts";
import { act, button } from "./controls.ts";
import { cx, h, svg, type Child, type Props } from "./dom.ts";
import { failureMark, fixWords, notice, type Tone } from "./notices.ts";

export const label = (words: Child, count?: string, caption?: string, filtering = false) =>
    h(
        "h2",
        { id: "list-label", class: cx("label", filtering && "filtering") },
        h("span", { class: "lc" }, h("span", {}, words), count && h("span", { class: "num", "data-key": "count" }, count)),
        caption && h("span", { class: "cap", "data-key": "caption" }, caption)
    );

/** One Tab stop; ↑ and ↓ move between its `data-rove` rows. */
export const list = (...items: Child[]) => h("ul", { class: "list", role: "list", "aria-labelledby": "list-label", "data-list": "" }, ...items);

export const row = (key: string, props: Props, ...children: Child[]) =>
    h("li", { "data-key": key }, button({ class: "row", "data-rove": key, tabindex: -1, ...props }, ...children));

export const typedRow = (mark: IconName, words: string, props: Props) =>
    row("typed", { class: "row one active", "data-enter": "", ...props }, h("span", { class: "lead" }, svg(mark, 16)), h("span", { class: "title" }, words), h("span", { class: "end" }, enterKey()));

export const enterKey = () => h("span", { class: "kbd", "data-key": "enter", "aria-hidden": "true" }, svg("corner-down-left", 12));

export const tallyOf = (page: Page<unknown>, matches: number | null): string => {
    if (matches === null) return count(page.total);
    if (page.more === null) return `${count(matches)} of ${count(page.total)}`;
    return `${count(matches)} of ${count(page.rows.length)} loaded`;
};

export const moreRow = (list: "repos" | "open" | "closed", more: "idle" | "loading", words: string, name: string) =>
    h(
        "li",
        { "data-key": `more:${list}` },
        button(
            {
                class: "more-btn",
                "data-rove": `more:${list}`,
                tabindex: -1,
                "aria-label": name,
                "aria-busy": more === "loading" ? "true" : null,
                "aria-disabled": more === "loading" ? "true" : null,
                ...act("more", list),
            },
            more === "loading" ? svg("loader-circle", 16, "spin") : svg("chevron-down", 16),
            h("span", {}, more === "loading" ? "Loading…" : words)
        )
    );

export const skeleton = (rows: number, twoLines = false, first?: Child) =>
    h(
        "div",
        { class: "list", "aria-busy": "true", "aria-label": "Loading" },
        first,
        Array.from({ length: rows }, (_, i) =>
            twoLines
                ? h("div", { class: "sk-row two" }, h("span", { class: "sk circle" }), h("span", { class: "lines" }, bar([86, 64, 92, 72, 58, 80][i % 6]), bar([46, 38, 52, 42][i % 4])), h("span"))
                : h("div", { class: "sk-row" }, h("span", { class: "sk circle" }), bar([52, 34, 28, 44, 38, 60, 30, 48][i % 8]), h("span", { class: "sk count" }))
        )
    );

const bar = (percent: number) => h("span", { class: "sk", style: `width: ${percent}%` });

export const listState = ({ tone, mark, heading, words, extra, actions }: { tone: Tone; mark: IconName; heading: string; words: Child; extra?: Child; actions?: Child[] }) =>
    h(
        "div",
        { class: "scroll" },
        h(
            "div",
            { class: "empty", role: tone === "bad" ? "alert" : null },
            h("span", { class: cx("tile", tone) }, svg(mark, 18)),
            h("h2", {}, heading),
            h("p", {}, words),
            extra,
            actions?.length ? h("div", { class: "acts", "data-key": "acts" }, actions) : null
        )
    );

/** Why an action failed, over a list: amber when Drawdy refused a command, else a red line. */
export const listError = (error: PanelError) =>
    error.on === "notice"
        ? h("div", { class: "notice-wrap", "data-key": "list-notice", role: "alert" }, notice("warn", "triangle-alert", h("p", {}, fixWords(error.text, error.fix))))
        : h(
              "p",
              { class: "err-text list-err", "data-key": "list-error", role: "alert" },
              svg(failureMark(error.offline), 14),
              h(
                  "span",
                  {},
                  fixWords(error.text, error.fix),
                  // Only a list's own error tries again from here: any other error over a list has nothing to retry.
                  error.on === "list" && button({ class: "text-btn", "data-key": "retry", ...act("reload") }, "Try again")
              )
          );
