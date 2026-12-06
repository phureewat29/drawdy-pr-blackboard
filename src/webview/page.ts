/** One string, not a second build: Drawdy's marketplace builds the extension as one plain build. */

import type { ModuleStyling } from "@drawdy/driver-protocol";
import { MARKDOWN_CSS } from "../lib/render/markdown/style.ts";
import { PALETTES, STRING_TEXT, type Palette } from "../lib/board/palette.ts";
import type { Example } from "../shared/protocol.ts";
import { PANEL_SCRIPT } from "./script.ts";
import { PANEL_CSS, PANEL_MD_CSS } from "./styles.ts";

const FROM_CARDS: readonly (keyof Palette)[] = ["add", "del", "add-gut", "blue", "md-link", "md-code-bg", "md-border", "add-bg", "del-bg", "k", "s", "n", "c", "f", "t"];

/** Drawdy's `--dd-` tokens, then the cards' colours the panel shares, then each string's colour as `--string-0` to `--string-7`. */
export const themeCss = (styling: ModuleStyling): string =>
    `color-scheme: ${styling.theme};` +
    Object.entries(styling.tokens ?? {})
        .filter(([key]) => key.startsWith("--dd-"))
        .map(([key, value]) => `${key}: ${value};`)
        .join("") +
    FROM_CARDS.map((k) => `--${k}: ${PALETTES[styling.theme][k]};`).join("") +
    STRING_TEXT[styling.theme].map((colour, i) => `--string-${i}: ${colour};`).join("");

// Nothing in an inline script may close the element or open the HTML parser's escaped-script states.
const inlineSafe = (js: string): string =>
    js.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "\\x3C!--").replace(/<script/gi, "\\x3Cscript");

// The theme as it is now; the driver sends each change after.
export const webviewHtml = (styling: ModuleStyling, examples: readonly Example[]): string => {
    const json = JSON.stringify(examples).replace(/</g, "\\u003c");
    return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style id="theme">:root{${themeCss(styling)}}</style>
<style>${PANEL_CSS}${MARKDOWN_CSS}${PANEL_MD_CSS}</style>
<script type="application/json" id="examples">${json}</script>
</head>
<body>
<div id="panel" class="screen"></div>
<script type="module">${inlineSafe(PANEL_SCRIPT)}</script>
</body>
</html>`;
};
