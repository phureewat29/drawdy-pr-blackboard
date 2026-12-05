/** Blocks are found as Vue's and Svelte's parsers find them; a file whose blocks can't be read cleanly is no component here, and gets line-pattern cards. */

import { extensionOf } from "../../core/paths.ts";
import type { ParseInput } from "../../engine/syntax.ts";
import { svelteBlocks } from "./components/svelte.ts";
import { vueBlocks } from "./components/vue.ts";

export type Block = {
    /** Offsets of its code, between its tags. */
    start: number;
    end: number;
    /** Code that runs once per instance: Vue's `<script setup>`, Svelte's instance script. The other block can't see its names. */
    inner: boolean;
};

export type Component = {
    framework: "vue" | "svelte";
    /** The grammar its blocks are parsed with; TypeScript's when it has none, as the likeliest loaded. */
    grammar: "typescript" | "tsx" | "javascript";
    blocks: Block[];
    /** Type parameters the inner block's tag declares: `generic="T extends Item"`. */
    generics: string[];
};

/** A `.vue` or `.svelte` file's component; undefined for any other file, null when its blocks can't be read cleanly. */
export const componentOf = (path: string, text: string): Component | null | undefined => {
    const ext = extensionOf(path);
    if (ext !== "vue" && ext !== "svelte") return undefined;
    // Control characters other than whitespace: the parsers' character tests differ on them.
    if (/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(text)) return null;
    return ext === "vue" ? vueBlocks(text) : svelteBlocks(text);
};

const blank = (text: string) => text.replace(/[^\r\n]/g, " ");

/** Its own length, all but line breaks outside its blocks blank, and a `;` where a block that another follows closes, so no statement runs on into the next. */
const blocksText = (text: string, c: Component): string => {
    const { out, at } = c.blocks.reduce(
        (done, b, i) => {
            const joined = done.out + blank(text.slice(done.at, b.start)) + text.slice(b.start, b.end);
            return i < c.blocks.length - 1 && text[b.end] === "<" ? { out: `${joined};`, at: b.end + 1 } : { out: joined, at: b.end };
        },
        { out: "", at: 0 },
    );
    return out + blank(text.slice(at));
};

export const componentInput = (path: string, text: string): ParseInput | null => {
    const c = componentOf(path, text);
    return c ? { grammar: c.grammar, text: blocksText(text, c) } : null;
};
