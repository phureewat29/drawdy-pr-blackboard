import { emojify } from "./emoji.ts";

/** A PR title split on backticks: `Add \`data\` property` is text, code, text. Text shows its emoji, as GitHub's does. */
export type Segment = { text: string; code: boolean };

export const segments = (title: string): Segment[] =>
    title
        .split("`")
        .map((text, i) => ({ text: i % 2 === 1 ? text : emojify(text), code: i % 2 === 1 }))
        .filter((s) => s.text.length > 0);
