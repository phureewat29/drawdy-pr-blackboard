import type { IconName } from "../lib/render/icons.ts";
import { act, button } from "./controls.ts";
import { cx, h, svg } from "./dom.ts";

type FieldSpec = { icon: IconName; placeholder: string; label: string; value: string; error: string | null };

export const field = ({ icon, placeholder, label, value, error }: FieldSpec) => [
    h(
        "div",
        { class: "top" },
        h(
            "div",
            { class: cx("field", error && "invalid") },
            svg(icon, 14),
            h("input", {
                id: "field",
                type: "text",
                autocomplete: "off",
                spellcheck: "false",
                enterkeyhint: "go",
                "aria-label": label,
                placeholder,
                "aria-invalid": error ? "true" : null,
                "aria-describedby": error ? "field-error" : null,
            }),
            value && button({ class: "icon-btn clear", "data-key": "clear", "aria-label": "Clear", "data-tip": "Clear", ...act("clear-field") }, svg("x", 14))
        ),
        error && errorLine("field-error", error)
    ),
];

export const errorLine = (id: string, words: string) => h("p", { id, class: "err-text", role: "alert" }, svg("circle-x", 14), h("span", {}, words));
