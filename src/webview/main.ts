/** Bundled with its imports into src/webview/script.ts by `node scripts/worker.ts panel`; the page inlines it. */

import type { WebviewToDriver } from "../shared/protocol.ts";
import { invariant } from "../vendor/es-toolkit.ts";
import { driverMessage, examplesOf } from "./messages.ts";
import { createPanel } from "./panel.ts";

const api = acquireDrawdyApi();
const post = (message: WebviewToDriver) => api.postMessage(message);
// The examples come with the page, so the panel's script carries no Markdown parser.
const examples = examplesOf(document.getElementById("examples")?.textContent);
const theme = document.getElementById("theme");
const root = document.getElementById("panel");
invariant(root, "The panel's page has no #panel");
const panel = createPanel(root, post, examples);

api.onMessage((raw) => {
    const message = driverMessage(raw);
    if (message?.type === "theme" && theme) theme.textContent = `:root{${message.css}}`;
    if (message?.type === "view") panel.show(message.view);
});

post({ type: "ready" });
