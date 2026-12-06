import type { IconName } from "../lib/render/icons.ts";
import type { Segment } from "../lib/render/segments.ts";
import { count, plural } from "../lib/core/text.ts";
import type { Annotation, Parent, PrBlock } from "../shared/protocol.ts";
import { act, button } from "./controls.ts";
import { cx, h, svg, type Child } from "./dom.ts";
import { annotation, warnMark } from "./notices.ts";

export const title = (parts: readonly Segment[]): Child[] => parts.map((s) => (s.code ? h("code", {}, s.text) : s.text));

export const splitTag = (label: string): [string, string] => {
    const at = label.lastIndexOf("#");
    return at < 0 ? [label, ""] : [label.slice(0, at), label.slice(at + 1)];
};

export const backTo = (parent: Parent): string => (parent.to === "repo" ? `Back to ${parent.owner}/${parent.name}` : "Back");

export const PRIVATE_NOTICE = "Private repository: anyone who can open this board can read its code.";

export const warnings = (at: string, notes: readonly Annotation[], open: boolean) =>
    notes.length === 0
        ? null
        : h(
              "div",
              { class: cx("warnings", open && "open"), "data-key": `warnings:${at}` },
              button(
                  { class: "summary", "aria-expanded": String(open), "aria-controls": `${at}-list`, ...act("notes", at) },
                  warnMark(),
                  h("span", {}, plural(notes.length, "warning")),
                  svg("chevron-down", 16)
              ),
              h(
                  "div",
                  { class: "warnings-wrap" },
                  h(
                      "div",
                      { id: `${at}-list`, class: "warnings-list" },
                      notes.map((n) => h("div", { class: "annotation", "data-key": n.title }, warnMark(), annotation(n)))
                  )
              )
          );

const STATE_MARKS = { open: "git-pull-request", draft: "git-pull-request-draft", merged: "git-merge", closed: "git-pull-request-closed" } as const satisfies Record<string, IconName>;
export const STATE_NAMES = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" } as const;

export const stateMark = (state: keyof typeof STATE_MARKS) => svg(STATE_MARKS[state], 16, `state-${state}`);

export const prBlock = (pr: PrBlock, flat = false) =>
    h(
        "div",
        { class: cx("prhead", flat && "flat") },
        h("p", { class: "title" }, title(pr.title)),
        h(
            "p",
            { class: "prmeta" },
            h("span", { class: `pill ${pr.state}` }, svg(STATE_MARKS[pr.state], 12), STATE_NAMES[pr.state]),
            h("span", { class: "num" }, h("span", { class: "add" }, `+${count(pr.additions)}`), " ", h("span", { class: "del" }, `−${count(pr.deletions)}`)),
            h("span", { class: "who" }, `${pr.author} · ${plural(pr.files, "file")}`)
        )
    );
