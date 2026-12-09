import { describe, expect, it } from "@jest/globals";
import { present } from "../../../test/result.ts";
import { loaded } from "../../../test/suite.ts";
import { getOrThrow } from "../../core/maps.ts";
import { honoFixture, reviewOf } from "../../../test/fixture.ts";
import { fileMessage, filePane, firstLineOf, pinCard } from "../card.ts";
import { CARD } from "./grid.ts";
import { allLines } from "../diff.ts";
import type { CodePin } from "../review.ts";
import { READ } from "../limits.ts";

const hono = loaded(async () => {
    const saved = honoFixture();
    return { raw: saved.raw, review: await reviewOf(saved) };
});

// The read tier's limit, as the driver passes it.
const pin = (name: string) => present(hono().review.pins.find((p): p is CodePin => p.kind !== "pr" && p.name === name));
const pageOf = (name: string, text: string | null = hono().raw.get(pin(name).path) ?? null) =>
    filePane(pin(name), hono().review, text, firstLineOf(pinCard(pin(name), hono().review)));
/** Every row of the whole file in order: a head line by its number, a deleted line with none. */
const rowsOf = (html: string) =>
    [...html.matchAll(/<p(?: class="([^"]*)")?><i>(\d*)<\/i>(?:<b>([+−])<\/b>)?<code[^>]*>(.*?)<\/code><\/p>/g)].map(([, classes, n, sign, code]) => ({
        n: n ? Number(n) : null,
        classes: classes ?? "",
        sign: sign ?? "",
        code,
    }));
const linesOf = (html: string) => rowsOf(html).flatMap((r) => (r.n === null ? [] : [{ ...r, n: r.n }]));
const numbered = (html: string, has: string) => linesOf(html).flatMap((l) => (l.classes.split(" ").includes(has) ? [l.n] : []));

describe("View file", () => {
    it("shows every line of the file at the head commit, numbered from 1, under its path and the commit it comes from", () => {
        const { html } = pageOf("compose()");
        expect(linesOf(html).map((l) => l.n)).toEqual(Array.from({ length: 77 }, (_, i) => i + 1));
        expect(html).toContain(`<header><span class="path"><span class="dir">src/</span><span class="base">compose.ts</span></span><span class="where">PR head ${hono().review.pr.headSha.slice(0, 7)} · 77 lines</span></header>`);
        expect(linesOf(html)[17].code).toContain("compose = &lt;E");
        expect(html).not.toContain("compose = <E");
    });

    it("marks the PR's added lines as the cards do: tinted, with +, an edit's changed words marked", () => {
        const { html } = pageOf("compose()");
        const added = allLines(present(hono().review.files.find((f) => f.path === "src/compose.ts")).hunks).flatMap((l) => (l.t === "add" ? [present(l.n)] : []));
        expect(added).toEqual([4, 5, 6, 56, 57, 58, 59]);
        expect(numbered(html, "add")).toEqual(added);
        expect(linesOf(html).flatMap((l) => (l.sign ? [l.n] : []))).toEqual(added);
        expect(linesOf(html).every((l) => l.sign !== "−")).toBe(true);
        expect(linesOf(html)[57].code).toBe("            context.error = err<mark>or</mark>");
        expect(html).toContain(".add { background: var(--add-bg); } .add > i { background: var(--add-gut); } .add > b { color: var(--add); }");
    });

    it("shows each deleted line where it stood, before the head line that follows it, unnumbered, with − and its changed words marked", () => {
        const rows = rowsOf(pageOf("compose()").html);
        const at = rows.findIndex((r) => r.n === 56);
        expect(rows.slice(at - 4, at + 1).map((r) => [r.n, r.sign, r.classes.split(" ")[0]])).toEqual([
            [55, "", "own"],
            [null, "−", "del"],
            [null, "−", "del"],
            [null, "−", "del"],
            [56, "+", "add"],
        ]);
        expect(rows[at - 3].code).toContain("<k>instanceof</k> <t>Error</t>");
        expect(rows[at - 3].code).toContain("<mark>");
        expect(rows.filter((r) => r.sign === "−")).toHaveLength(present(hono().review.files.find((f) => f.path === "src/compose.ts")).deletions);
        // A file whose last lines go: they stand after the head's last line.
        const ended = filePane(pin("compose()"), hono().review, "a\nb\n", 1);
        expect(rowsOf(ended.html).slice(0, 2).map((r) => r.n)).toEqual([1, 2]);
        expect(rowsOf(ended.html).slice(2).every((r) => r.n === null && r.sign === "−")).toBe(true);
    });

    it("marks the card's own lines along a rail: a declaration's, a file card's ranges, none for a card about its whole file", () => {
        expect(numbered(pageOf("compose()").html, "own")).toEqual(Array.from({ length: 60 }, (_, i) => 18 + i));
        expect(numbered(pageOf("toError()").html, "own")).toEqual([4, 5]);
        expect(numbered(pageOf("hono-base.ts imports").html, "own")).toEqual([7]);
        expect(numbered(pageOf("compose.test.ts").html, "own")).toEqual([]);
        expect(pageOf("compose()").html).toContain(".lines > p.own > i { color: var(--ink2); box-shadow: inset 3px 0 0 var(--ink3); }");
    });

    it("opens at the card's first line, as a fold opens at its own, else at the first change", () => {
        expect(numbered(pageOf("compose()").html, "focus")).toEqual([18]);
        expect(numbered(pageOf("hono-base.ts imports").html, "focus")).toEqual([4]);
        expect(numbered(pageOf("compose.test.ts").html, "focus")).toEqual([235]);
        const compose = pin("compose()");
        expect(numbered(filePane(compose, hono().review, getOrThrow(hono().raw, "src/compose.ts"), null).html, "focus")).toEqual([4]);
        expect(numbered(filePane(compose, hono().review, getOrThrow(hono().raw, "src/compose.ts"), 60).html, "focus")).toEqual([60]);
        // Line 56's deleted lines stand before it, so the first of them is where the pane opens.
        expect(rowsOf(filePane(compose, hono().review, getOrThrow(hono().raw, "src/compose.ts"), 56).html).find((r) => r.classes.includes("focus"))?.sign).toBe("−");
        const { html } = pageOf("compose()");
        const script = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));
        expect(script).toContain('querySelector(".focus")');
        expect(() => new Function(script)).not.toThrow();
    });

    it("is highlighted as the cards are, each colour a short tag, so a long file's page stays small", () => {
        const { html } = pageOf("compose()");
        expect(linesOf(html)[17].code).toBe("<k>export</k> <k>const</k> compose = &lt;E <k>extends</k> <t>Env</t> = <t>Env</t>&gt;(");
        expect(html.slice(html.indexOf('<div class="lines"'))).not.toContain("<span");
        expect(html).toContain("k { color: var(--k); } s { color: var(--s); text-decoration: none; }");
        expect(html).toContain("@media (prefers-color-scheme: dark)");
    });

    it("wraps a long line under its own indent, and gives a short one no style for it", () => {
        const { html } = pageOf("compose()");
        expect(html).toContain('<p class="add"><i>5</i><b>+</b><code style="padding-left:4ch;text-indent:-4ch">  err <k>instanceof</k>');
        expect(html).toContain('<p class="own focus"><i>18</i><code><k>export</k>');
    });

    it("is as tall as its lines, a long line counted per row it wraps to", () => {
        const deleted = present(hono().review.files.find((f) => f.path === "src/compose.ts")).deletions;
        const three = filePane(pin("compose()"), hono().review, "a\nb\nc\n", null);
        expect(three.height(720)).toBe(CARD.header + (3 + deleted) * CARD.row + CARD.padBottom);
        // 300 characters wrap to 4 rows of a code column 656 wide.
        const long = filePane(pin("compose()"), hono().review, `a\n${"x".repeat(300)}\nc\n`, null);
        expect(long.height(720)).toBe(three.height(720) + 3 * CARD.row);
        expect(pageOf("compose()").height(720)).toBeGreaterThan(77 * CARD.row);
    });

    it("shows the card's part of the diff, under why, when GitHub didn't send the file or it is over the read limit", () => {
        const say = (text: string | null) => filePane(pin("compose()"), hono().review, text, 56).html;
        const header = `<span class="base">compose.ts</span></span><span class="where">PR head ${hono().review.pr.headSha.slice(0, 7)}</span></header>`;
        expect(say(null)).toContain(`${header}<p class="note">GitHub didn&#39;t send the whole file, so here is the card&#39;s part of it. Try again in a moment.</p><div class="">`);
        expect(say("x".repeat(READ.chars + 1))).toContain(
            `${header}<p class="note">This file is 400,001 characters long, and PR Blackboard shows whole files up to 400,000, so here is the card&#39;s part of it.</p><div class="">`
        );
        // compose()'s whole declaration, its deleted lines too, wrapped, at the line asked for.
        expect(say(null)).toContain('<div class="r focus add" data-at="56">');
        expect(say(null).match(/class="r [^"]*del"/g)).toHaveLength(3);
        expect(say(null)).not.toContain('class="fold"');
        expect(say("x".repeat(READ.chars))).toContain('<div class="lines"');
        const short = filePane(pin("compose()"), hono().review, null, null);
        expect(short.height(720)).toBeGreaterThan(CARD.header + 60 * CARD.row);
    });

    it("shows a file the PR deletes from its diff, whole there, with no note and nothing asked of GitHub", () => {
        const review = hono().review;
        const deleted = { ...review, files: review.files.map((f) => (f.path === "src/compose.ts" ? { ...f, status: "removed" as const } : f)) };
        const { html } = filePane(pin("compose()"), deleted, null, null);
        expect(html).not.toContain('class="note"');
        expect(html).toContain('<div class="r del"');
    });

    it("says plainly why it can't show a file that isn't text or is empty", () => {
        const say = (text: string | null) => filePane(pin("compose()"), hono().review, text, 18).html;
        const header = `<span class="base">compose.ts</span></span><span class="where">PR head ${hono().review.pr.headSha.slice(0, 7)}</span></header>`;
        const png = "\u0089PNG\r\n\u001a\n\u0000\u0000\u0000\rIHDR";
        expect(say(png)).toContain('<p class="note">This file isn&#39;t text, so PR Blackboard can&#39;t show it.</p>');
        expect(say(png + "x".repeat(READ.chars))).toContain("This file isn&#39;t text");
        expect(say("")).toContain('<p class="note">This file is empty.</p>');
        expect(fileMessage("src/compose.ts", hono().review.pr.headSha, "Reading the file…").html).toContain(`${header}<p class="note">Reading the file…</p>`);
    });

    it("drops a Windows line ending, and numbers a file with no last line break as one with it", () => {
        const crlf = filePane(pin("compose()"), hono().review, "a\r\nb\r\nc", null).html;
        expect(linesOf(crlf).map((l) => [l.n, l.code])).toEqual([
            [1, "a"],
            [2, "b"],
            [3, "c"],
        ]);
    });

    it("builds a 5,000-line file's page quickly, under three times the file's size", () => {
        const source = getOrThrow(hono().raw, "src/hono.test.ts").split("\n");
        const text = Array.from({ length: 5000 }, (_, i) => source[i % source.length]).join("\n");
        const started = performance.now();
        const { html } = filePane(pin("hono.test.ts"), hono().review, text, 1443);
        const took = performance.now() - started;
        expect(linesOf(html)).toHaveLength(5000);
        expect(html.length).toBeLessThan(text.length * 3);
        // About 30 ms on a laptop; the bound leaves room for a busy machine.
        expect(took).toBeLessThan(1000);
    });
});
