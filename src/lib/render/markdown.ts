/**
 * The description is untrusted, so `marked` only lexes it: every tag on the page is one PR Blackboard chose, all text
 * is escaped, and links are inert.
 */

export { markdownHtml } from "./markdown/blocks.ts";
export { blocksHeight, markdownBlocks } from "./markdown/heights.ts";
export { segmentsHtml } from "./markdown/inline.ts";
export { lexMarkdown } from "./markdown/lex.ts";
export { MARKDOWN_CSS } from "./markdown/style.ts";
