/**
 * @jest-environment jsdom
 */
import { describe, expect, it } from "@jest/globals";
import { h, patch } from "./dom.ts";

/** Patches a live tree built from `before` to `after`, and gives the live tree with what was focused and what moved. */
const patched = (before: () => HTMLElement, after: () => HTMLElement, focus: string) => {
    const live = before();
    document.body.replaceChildren(live);
    const kept = new Map([...live.querySelectorAll("[id]")].map((el) => [el.id, el]));
    document.getElementById(focus)?.focus();
    const moves = new MutationObserver(() => undefined);
    moves.observe(live, { childList: true });
    patch(live, after());
    const removed = moves.takeRecords().flatMap((r) => [...r.removedNodes]);
    return { live, kept, focused: document.activeElement?.id, removed };
};

describe("patching a screen onto the page", () => {
    it.each([
        ["a middle sibling goes", () => h("div", {}, h("p", {}, "a"), h("div", { class: "strip" }, "x"), h("button", { id: "b" }, "b")), () => h("div", {}, h("p", {}, "a"), h("button", { id: "b" }, "b"))],
        ["an unkeyed sibling of another tag goes", () => h("div", {}, h("p", {}, "why"), h("div", { class: "scroll" }, h("button", { id: "b" }, "b"))), () => h("div", {}, h("div", { class: "scroll" }, h("button", { id: "b" }, "b")))],
        ["a keyed sibling of the same tag comes", () => h("div", {}, h("div", { class: "scroll" }, h("button", { id: "b" }, "b"))), () => h("div", {}, h("div", { "data-key": "notice" }, "!"), h("div", { class: "scroll" }, h("button", { id: "b" }, "b")))],
        ["a sibling before a keyed one goes", () => h("div", {}, h("span", { class: "grow" }), h("footer", { "data-key": "foot" }, h("button", { id: "b" }, "b"))), () => h("div", {}, h("footer", { "data-key": "foot" }, h("button", { id: "b" }, "b")))],
    ])("keeps the elements after it in place, focus and all, when %s", (_, before, after) => {
        const { live, kept, focused, removed } = patched(before, after, "b");
        expect([live.querySelector("#b") === kept.get("b"), focused]).toEqual([true, "b"]);
        expect(removed.some((node) => node.contains(kept.get("b") ?? null))).toBe(false);
    });

    it("matches children by key, then by id, whatever moved around them", () => {
        const { live, kept } = patched(
            () => h("ul", {}, h("li", { "data-key": "x" }, "x"), h("li", { id: "y" }, "y")),
            () => h("ul", {}, h("li", { id: "y" }, "y2"), h("li", { "data-key": "x" }, "x2")),
            "y"
        );
        expect([live.textContent, live.querySelector("#y") === kept.get("y")]).toEqual(["y2x2", true]);
    });
});
