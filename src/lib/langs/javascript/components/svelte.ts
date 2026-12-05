import { skipWhile } from "../../../core/text.ts";
import type { Component } from "../components.ts";
import { typeParameters } from "./type-parameters.ts";

/** Svelte's whitespace: JavaScript's `\s`. */
const SVELTE_SPACE = /\s/;
const isSpace = (c: string) => SVELTE_SPACE.test(c);
/** A root `<script>` tag's attributes as Svelte reads them: static, `name` or `name=value`. */
const SVELTE_TAG = /^<script((?:\s+[^\s/>"'=]+(?:=(?:"[^"]*"|'[^']*'|[^>\s"']+))?)*)\s*>/;
const SVELTE_ATTR = /([^\s/>"'=]+)(?:=(?:"([^"]*)"|'([^']*)'|([^>\s"']+)))?/g;
/** `<svelte:options>` with static attributes, which may come before the scripts. */
const SVELTE_OPTIONS = /^<svelte:options(?:\s+[a-zA-Z][\w-]*(?:=(?:"[^"<>{}]*"|'[^'<>{}]*'|\{(?:true|false)\}))?)*\s*\/>/;
const SVELTE_LANG = /<!--[^]*?-->|<script\s+(?:[^>]*|(?:[^=>'"/]+=(?:"[^"]*"|'[^']*'|[^>\s]+)\s+)*)lang=(["'])?([^"' >]+)\1[^>]*>/g;
/** The attributes these rules take on a Svelte `<script>`, by the values each may have; `generics` on the instance script alone. */
const SVELTE_ATTRS = new Map<string, (value: string | true, module: boolean) => boolean>([
    ["lang", (value) => value === "ts"],
    ["module", (value) => value === true],
    ["context", (value) => value === "module"],
    ["generics", (_, module) => !module],
]);

/** Whether Svelte reads every script as TypeScript: the first `<script>` with a `lang`, comments skipped, says ts. */
const svelteTypeScript = (text: string): boolean => {
    // hot path: stops at the first script with a `lang`, as Svelte does; reading every match measured 16 times slower.
    for (const m of text.matchAll(SVELTE_LANG)) if (m[0][1] === "s") return m[2] === "ts";
    return false;
};

type Script = { attrs: Map<string, string | true>; start: number; end: number };
type Head = { i: number; scripts: readonly Script[] };

const scriptAt = (text: string, i: number, tag: RegExpExecArray): { script: Script; next: number } | null => {
    const pairs = [...tag[1].matchAll(SVELTE_ATTR)].map((m): [string, string | true] => [m[1], m[2] ?? m[3] ?? m[4] ?? true]);
    const attrs = new Map(pairs);
    const start = i + tag[0].length;
    const close = /<\/script\s*>/.exec(text.slice(start));
    if (attrs.size < pairs.length || !close) return null;
    return { script: { attrs, start, end: start + close.index }, next: start + close.index + close[0].length };
};

/** Past the whitespace and the next comment, `<svelte:options>` or root script; null for what these rules don't read, undefined where markup starts. */
const headStep = (text: string, head: Head): Head | null | undefined => {
    const i = skipWhile(text, head.i, isSpace);
    if (text.startsWith("<!--", i)) {
        const end = text.indexOf("-->", i + 4);
        return end < 0 ? null : { ...head, i: end + 3 };
    }
    const ahead = text.slice(i, i + 2000);
    const options = SVELTE_OPTIONS.exec(ahead);
    if (options) return { ...head, i: i + options[0].length };
    const tag = SVELTE_TAG.exec(ahead);
    if (!tag) return undefined;
    const read = scriptAt(text, i, tag);
    return read && { i: read.next, scripts: [...head.scripts, read.script] };
};

/**
 * The instance script and the module script, as `svelte/compiler`'s `parse` gives them. Only scripts before any
 * markup are taken, so none can sit inside an element or a block; a `<script` anywhere after them makes the file unread.
 */
export const svelteBlocks = (text: string): Component | null => {
    let head: Head = { i: 0, scripts: [] };
    // hot path: a one-pass scanner over the file's head: each step starts where the one before it ended.
    for (let next = headStep(text, head); next !== undefined; next = headStep(text, head)) {
        if (next === null) return null;
        head = next;
    }
    const { i, scripts } = head;
    if (/<script/i.test(text.slice(i)) || scripts.some((s) => /<script/i.test(text.slice(s.start, s.end)))) return null;
    const modules = scripts.filter((s) => s.attrs.has("module") || s.attrs.has("context"));
    if (modules.length > 1 || scripts.length - modules.length > 1) return null;
    if (scripts.some((s) => [...s.attrs].some(([name, value]) => !SVELTE_ATTRS.get(name)?.(value, modules.includes(s))))) return null;
    const generic = scripts.find((s) => !modules.includes(s))?.attrs.get("generics");
    const generics = generic === undefined ? [] : typeParameters(generic);
    if (!generics) return null;
    return { framework: "svelte", grammar: svelteTypeScript(text) || scripts.length === 0 ? "typescript" : "javascript", blocks: scripts.map((s) => ({ start: s.start, end: s.end, inner: !modules.includes(s) })), generics };
};
