import { skipWhile, wordSet } from "../../../core/text.ts";
import type { Component } from "../components.ts";
import { typeParameters } from "./type-parameters.ts";

/** `odd`: a value Vue reads other than as written: with an entity, or unquoted with a quote, `<`, `=` or a backquote in it. */
type Tag = { name: string; attrs: Map<string, string | true>; end: number; selfClosing: boolean; odd: boolean };

const VOID = wordSet("area base br col embed hr img input link meta param source track wbr");
const isSpace = (c: string | undefined) => c === " " || c === "\n" || c === "\t" || c === "\f" || c === "\r";
const isLetter = (c: string | undefined) => c !== undefined && /[a-zA-Z]/.test(c);
const inTagName = (c: string) => !isSpace(c) && c !== "/" && c !== ">";
const inAttrName = (c: string) => inTagName(c) && c !== "=";
const inBareValue = (c: string) => !isSpace(c) && c !== ">";

/** `odd` as on a tag; null for a quote never closed. */
const attrValue = (text: string, j: number): { value: string; odd: boolean; next: number } | null => {
    const q = text[j];
    if (q === '"' || q === "'") {
        const close = text.indexOf(q, j + 1);
        const value = text.slice(j + 1, close);
        return close < 0 ? null : { value, odd: value.includes("&"), next: close + 1 };
    }
    const end = skipWhile(text, j, inBareValue);
    const value = text.slice(j, end);
    return { value, odd: /["'<`=&]/.test(value), next: end };
};

/**
 * An opening tag at `i` (its `<`), read as Vue's tokenizer reads one; null for what these rules don't take: `<` where
 * an attribute would start, a quote, `<` or `&` in a name, a name twice, the file ending inside it.
 */
const readTag = (text: string, i: number): Tag | null => {
    const nameEnd = skipWhile(text, i + 1, inTagName);
    const name = text.slice(i + 1, nameEnd);
    const attrs = new Map<string, string | true>();
    let odd = false;
    let j = nameEnd;
    // hot path: a one-pass character scanner; an attribute read by a function of its own measured 45% slower.
    for (;;) {
        j = skipWhile(text, j, isSpace);
        const c = text[j];
        if (c === undefined || c === "<") return null;
        if (c === ">") return { name, attrs, end: j + 1, selfClosing: false, odd };
        // `/`, whitespace, `>` closes the tag itself; any other `/` is passed over.
        const k = c === "/" ? skipWhile(text, j + 1, isSpace) : -1;
        if (text[k] === ">") return { name, attrs, end: k + 1, selfClosing: true, odd };
        if (c === "/") {
            j = k;
            continue;
        }
        const start = j;
        j = skipWhile(text, j, inAttrName);
        const attr = text.slice(start, j);
        if (attr === "" || /["'<&]/.test(attr) || attrs.has(attr)) return null;
        j = skipWhile(text, j, isSpace);
        const read: { value: string | true; odd: boolean; next: number } | null = text[j] === "=" ? attrValue(text, skipWhile(text, j + 1, isSpace)) : { value: true, odd: false, next: j };
        if (!read) return null;
        attrs.set(attr, read.value);
        odd ||= read.odd;
        j = read.next;
    }
};

const tagClosed = (text: string, j: number, at: number): { at: number; end: number } | null => {
    const end = text.indexOf(">", j);
    return end < 0 ? null : { at, end: end + 1 };
};

/** Where raw text from `from` ends, as Vue's tokenizer ends a `<script>`'s: at `</name`, in any case, then whitespace or `>`; and where its closing tag ends. */
const closingTag = (text: string, from: number, name: string): { at: number; end: number } | null => {
    const close = `</${name}`;
    let k = 0;
    // hot path: a one-pass character scanner: `k` counts the characters of `</name` matched so far.
    for (let j = from; j < text.length; j++) {
        const c = text.charCodeAt(j);
        const matched = k === close.length;
        if (matched && (c === 62 || isSpace(text[j]))) return tagClosed(text, j, j - k);
        if (matched) k = 0;
        if ((c | 32) === close.charCodeAt(k)) {
            k++;
            continue;
        }
        if (k > 0) {
            k = c === 60 ? 1 : 0;
            continue;
        }
        j = text.indexOf("<", j + 1);
        if (j < 0) return null;
        k = 1;
    }
    return null;
};

/** Under `v-pre`, `{{ }}` is text. */
const preformatted = (tag: Tag) => [...tag.attrs.keys()].some((a) => a.startsWith("v-pre"));

/** A comment from `i` (its `<`), as Vue reads one (`<!-->` is empty): the offset after it, or -1. */
const vueComment = (text: string, i: number) => {
    const end = text.indexOf("-->", i + 2);
    return end < 0 ? -1 : end + 3;
};

const inText = (c: string) => c !== "<" && c !== "{";

/** The elements open inside a `<template>`, innermost first; the template's own is the last. */
type Open = { name: string; below: Open | null };
type InTemplate = { i: number; open: Open; close: { at: number; end: number } | null };

const nearest = (open: Open | null, name: string): Open | null => (open === null || open.name === name ? open : nearest(open.below, name));
const templateAt = (s: InTemplate, i: number): InTemplate | null => (i < 0 ? null : { i, open: s.open, close: null });

/** `</name …>`: closes the nearest open element of its name and those above it; the template's own ends the scan. */
const closeElement = (text: string, s: InTemplate): InTemplate | null => {
    const { i, open } = s;
    if (!isLetter(text[i + 2])) return null;
    const j = skipWhile(text, i + 2, inBareValue);
    const name = text.slice(i + 2, j);
    const end = text.indexOf(">", j);
    if (end < 0) return null;
    const closed = VOID.has(name) ? null : nearest(open, name.toLowerCase());
    if (closed && !closed.below) return { i, open, close: { at: i, end: end + 1 } };
    return { i: end + 1, open: closed?.below ?? open, close: null };
};

const openElement = (text: string, s: InTemplate): InTemplate | null => {
    const tag = readTag(text, s.i);
    if (!tag || preformatted(tag)) return null;
    const name = tag.name.toLowerCase();
    // Vue's raw-text tags start with these two letters as written: `<Title>` is a component.
    const raw = /^(sc|st|ti|te)/.test(tag.name) && /^(script|style|title|textarea)$/.test(name);
    if (raw && (name === "script" || name === "style")) return null;
    if (tag.selfClosing || VOID.has(tag.name)) return templateAt(s, tag.end);
    if (!raw) return { i: tag.end, open: { name, below: s.open }, close: null };
    return templateAt(s, rawTextEnd(text, tag.end, name) ?? -1);
};

/** Guard clauses, not `[applies, step]` rows: rows measured 35–45% slower on this scan. */
const templateStep = (text: string, s: InTemplate): InTemplate | null => {
    const { i } = s;
    if (text[i] === "{" && text[i + 1] === "{") return templateAt(s, afterInterpolation(text, i));
    if (text[i] !== "<") return templateAt(s, skipWhile(text, i + 1, inText));
    if (text.startsWith("<!--", i)) return templateAt(s, vueComment(text, i));
    if (text[i + 1] === "/") return closeElement(text, s);
    if (!isLetter(text[i + 1])) return text[i + 1] === "!" || text[i + 1] === "?" ? null : templateAt(s, i + 1);
    return openElement(text, s);
};

/**
 * Read as HTML: a closing tag closes the nearest open one of its name and those above it. Null on `v-pre`, a
 * `<script>` or `<style>` inside it, or a `<title>` or `<textarea>` holding markup.
 */
const templateEnd = (text: string, from: number): { at: number; end: number } | null => {
    let s: InTemplate | null = { i: from, open: { name: "template", below: null }, close: null };
    // hot path: a one-pass character scanner: each step starts where the one before it ended.
    while (s && !s.close && s.i < text.length) s = templateStep(text, s);
    return s?.close ?? null;
};

const afterInterpolation = (text: string, open: number): number => {
    const close = text.indexOf("}}", open + 2);
    return close < 0 ? -1 : close + 2;
};

/** Where a raw-text element ends, its text perhaps holding `{{ }}`: after its closing tag; null when nothing closes it there. */
const rawTextEnd = (text: string, from: number, name: string): number | null => {
    const lt = text.indexOf("<", from);
    const open = text.indexOf("{{", from);
    if (open >= 0 && (lt < 0 || open < lt)) {
        const after = afterInterpolation(text, open);
        return after < 0 ? null : rawTextEnd(text, after, name);
    }
    const end = lt < 0 ? null : closingTag(text, lt, name);
    return end && end.at === lt ? end.end : null;
};

const VUE_GRAMMARS = new Map<string | true | undefined, Component["grammar"]>([
    [undefined, "javascript"],
    ["js", "javascript"],
    ["jsx", "javascript"],
    ["ts", "typescript"],
    ["tsx", "tsx"],
]);

const vueScriptTag = (tag: Tag): boolean => {
    const setup = tag.attrs.get("setup");
    return [...tag.attrs.keys()].every((a) => a === "lang" || a === "setup" || (a === "generic" && !!setup)) && (setup === undefined || setup === true || setup === "");
};

type AtTop = { i: number; scripts: readonly { tag: Tag; start: number; end: number }[]; template: boolean; srcs: boolean };

const topAt = (s: AtTop, i: number): AtTop | null => (i < 0 ? null : { ...s, i });

const block = (text: string, s: AtTop): AtTop | null => {
    const tag = readTag(text, s.i);
    if (!tag || tag.odd || !/^[a-z][a-z0-9-]*$/.test(tag.name)) return null;
    if (tag.selfClosing) return tag.name === "script" || tag.name === "template" ? null : topAt(s, tag.end);
    const lang = tag.attrs.get("lang");
    const html = tag.name === "template" && (lang === undefined || lang === true || lang === "" || lang === "html");
    if (html && (s.template || preformatted(tag))) return null;
    const close = html ? templateEnd(text, tag.end) : closingTag(text, tag.end, tag.name);
    if (!close) return null;
    const script = tag.name === "script";
    const scripts = script && text.slice(tag.end, close.at).trim() !== "" ? [...s.scripts, { tag, start: tag.end, end: close.at }] : s.scripts;
    return { i: close.end, scripts, template: s.template || html, srcs: s.srcs || (script && tag.attrs.has("src")) };
};

const topStep = (text: string, s: AtTop): AtTop | null => {
    const { i } = s;
    if (text[i] === "{" && text[i + 1] === "{") return topAt(s, afterInterpolation(text, i));
    if (text[i] !== "<") return topAt(s, skipWhile(text, i + 1, inText));
    if (text.startsWith("<!--", i)) return topAt(s, vueComment(text, i));
    if (!isLetter(text[i + 1])) return /[!?/]/.test(text[i + 1] ?? "") ? null : topAt(s, i + 1);
    return block(text, s);
};

/** The blocks of a `.vue` file: its top-level `<script>` and `<script setup>`, as `@vue/compiler-sfc`'s `parse` gives them. */
export const vueBlocks = (text: string): Component | null => {
    let top: AtTop | null = { i: 0, scripts: [], template: false, srcs: false };
    // hot path: a one-pass character scanner: each step starts where the one before it ended.
    while (top && top.i < text.length) top = topStep(text, top);
    if (!top || top.srcs || !top.scripts.every(({ tag }) => vueScriptTag(tag))) return null;
    const { scripts } = top;
    const langs = new Set(scripts.map(({ tag }) => tag.attrs.get("lang")));
    const setups = scripts.filter(({ tag }) => tag.attrs.has("setup")).length;
    if (setups > 1 || scripts.length - setups > 1 || langs.size > 1) return null;
    const grammar = VUE_GRAMMARS.get([...langs][0]);
    if (!grammar) return null;
    const generic = scripts.find((s) => s.tag.attrs.has("setup"))?.tag.attrs.get("generic");
    const generics = generic === undefined ? [] : typeParameters(generic);
    if (!generics) return null;
    return { framework: "vue", grammar: scripts.length > 0 ? grammar : "typescript", blocks: scripts.map((s) => ({ start: s.start, end: s.end, inner: s.tag.attrs.has("setup") })), generics };
};
