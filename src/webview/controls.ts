import { h, keyed, svg, type Child, type Props } from "./dom.ts";
import type { Act } from "./ui.ts";

export const act = (name: Act, arg?: string): Props => ({ "data-act": name, "data-arg": arg });

export const button = (props: Props, ...children: Child[]) => h("button", { type: "button", ...props }, ...children);

/** Words for screen readers only. */
export const sr = (words: string) => h("span", { class: "sr" }, words);

export const header = (back: string, heading: Child, ...actions: Child[]) =>
    h(
        "header",
        { class: "bar" },
        button({ id: "back", class: "icon-btn", "aria-label": back, "data-tip": back, ...act("back") }, svg("arrow-left", 16)),
        h("h1", {}, heading),
        h("span", { class: "grow" }),
        ...actions
    );

export const where = (repo: string, isPrivate: boolean, number?: string) => [
    isPrivate && keyed("lock", svg("lock", 13)),
    h("span", { class: "t" }, isPrivate && keyed("private", sr("Private: ")), repo, number && h("span", { class: "dim", "data-key": "number" }, `#${number}`)),
];

export const confirm = (lines: Child[], yes: { label: string; act: Act }, no: { label: string; act: Act }, ids: { yes: string; no: string }) =>
    h(
        "div",
        { class: "ask", "data-key": "ask", role: "group", "aria-labelledby": `${ids.yes}-words` },
        h("p", { id: `${ids.yes}-words` }, lines.map((line) => h("span", {}, line))),
        button({ id: ids.yes, class: "yes", "aria-label": yes.label, ...act(yes.act) }, svg("check", 16)),
        button({ id: ids.no, class: "no", "aria-label": no.label, ...act(no.act) }, svg("x", 16))
    );

/** A link the panel can't open: it breaks only after a slash, and Copy takes it with `https://`. */
export const copyBox = (id: string, url: string, name: string, clamp = false) => {
    const parts = url.split(/(?<=\/)/).flatMap((part, i) => (i > 0 ? [h("wbr"), h("span", { class: "nowrap" }, part)] : [h("span", { class: "nowrap" }, part)]));
    return h(
        "div",
        { class: "copy" },
        h("span", { id, class: "url" }, clamp ? h("span", { class: "clamp" }, parts) : parts),
        button({ id: `copy-${id}`, class: "icon-btn copy-btn", "aria-label": name, "data-tip": "Copy", ...act("copy", `https://${url}`) }, svg("copy", 16, "copy-mark"), svg("check", 16, "check"))
    );
};
