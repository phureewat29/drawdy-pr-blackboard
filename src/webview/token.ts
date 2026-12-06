/** The field is masked in every state, and the token itself never reaches the panel. */

import { count, plural } from "../lib/core/text.ts";
import type { AccessView, TokenView } from "../shared/protocol.ts";
import { omit } from "../vendor/es-toolkit.ts";
import { act, button, confirm, copyBox, header } from "./controls.ts";
import { cx, h, keyed, svg, type Child } from "./dom.ts";
import { errorLine } from "./field.ts";
import { errorStrip, fixWords, keyStoreWords, notice } from "./notices.ts";
import { errorShown, type Ui } from "./ui.ts";

const TEMPLATE_URL = "github.com/settings/personal-access-tokens/new?name=PR+Blackboard&contents=read&pull_requests=read";
export const TOKENS_URL = "github.com/settings/personal-access-tokens";

export const tokenShape = (view: TokenView, ui: Ui) => {
    const { state, login } = view.access;
    const blocked = state === "signed-out" || state === "denied";
    const has = state === "saved" || state === "refused" || (blocked && login !== null);
    const replacing = has && !blocked && ui.token.replacing;
    // A PR waiting opens once a token is saved; with one saved that GitHub takes, editing it on GitHub may be enough.
    const form = !blocked && (!has || replacing || state === "refused" || (view.resume !== null && state !== "saved"));
    return { blocked, has, replacing, form, removing: has && ui.token.removing };
};

export const tokenScreen = (view: TokenView, ui: Ui): Child[] => {
    const shown = errorShown(view, ui);
    // The token's fix is this view: no button leads here.
    const strip = shown && errorStrip(shown.fix === "token" ? omit(shown, ["fix"]) : shown, view.access);
    return ui.token.guide ? guide(ui.token.topics, strip) : tokenView(view, ui, strip);
};

const scopes = () => h("span", { class: "scopes" }, ["Contents", "Pull requests", "Metadata"].map((name) => scope(name)));
const scope = (name: string) => h("span", { class: "scope" }, `${name}: Read-only`);
const finePrint = () => h("p", { id: "token-fine", class: "fine" }, svg("lock", 14), h("span", {}, "Encrypted in your Drawdy account. Other extensions can't read it. Sent only to GitHub."));

const howto = () =>
    h(
        "ol",
        { id: "howto", class: "steps-howto", role: "list", "aria-label": "Create a token" },
        h("li", {}, h("span", {}, h("b", {}, "Create a fine-grained token."), " This link opens GitHub's form with the name and permissions filled in:"), copyBox("token-url", TEMPLATE_URL, "Copy the link", true)),
        h("li", {}, h("span", {}, h("b", {}, "Resource owner:"), " your account, or the organization that owns the repositories.")),
        h("li", {}, h("span", {}, h("b", {}, "Repository access:"), " Only select repositories. Pick the ones you review.")),
        h("li", {}, h("span", {}, h("b", {}, "Permissions:"), " these three. GitHub adds the last one itself."), scopes()),
        h("li", {}, h("span", {}, h("b", {}, "Generate token"), ", copy it, and paste it here."))
    );

const tokenView = (view: TokenView, ui: Ui, strip: Child): Child[] => {
    const { state, busy, error } = view.access;
    const { blocked, has, replacing, form, removing } = tokenShape(view, ui);
    const folded = has && form;
    const checking = busy === "checking";
    const invalid = error !== null && !error.fix;
    const resume = view.resume && resumeWords(view.resume, state === "saved" && !replacing, state === "refused" || replacing);
    return [
        header("Back", h("span", { id: "token-title", class: "t" }, "GitHub token"), button({ id: "guide-open", class: "text-btn", "aria-label": "Token guide", "data-tip": "Setup, organizations and fixes", ...act("guide") }, svg("book-open", 14), "Guide")),
        strip,
        h(
            "div",
            { id: "token-body", class: "body scroll" },
            resume && keyed("resume", notice("", "info", h("span", { id: "resume" }, resume))),
            ui.token.removed &&
                keyed("removed", notice("", "info", [h("p", { id: "removed" }, "Token removed. It still works on GitHub until you delete it there:"), h("div", { class: "copy-gap" }, copyBox("delete-url", TOKENS_URL, "Copy the link to your tokens"))])),
            blocked && storeNotice(view),
            has && account(view, { blocked, replacing, form, removing }),
            state === "saved" && !replacing && h("div", { id: "manage", class: "sub" }, h("span", {}, "A repository missing? Add it to the token on GitHub:"), copyBox("manage-url", TOKENS_URL, "Copy the link to your tokens")),
            !has && !blocked && !view.resume && !ui.token.removed && h("p", { id: "token-lead", class: "lead-text" }, "Browse your repositories and open private PRs, with 5,000 GitHub requests an hour instead of 60."),
            folded && button({ id: "steps-toggle", class: "disclose", "aria-expanded": String(ui.token.steps), "aria-controls": "howto", ...act("steps") }, "How to create a token", svg(ui.token.steps ? "chevron-up" : "chevron-down", 16)),
            form && (!folded || ui.token.steps) && howto(),
            !form && !blocked && finePrint()
        ),
        form &&
            h(
                "div",
                { id: "token-foot", class: "tfoot" },
                h(
                    "div",
                    { class: cx("field", invalid && "invalid") },
                    svg("key-round", 14),
                    h("input", {
                        id: "token-input",
                        type: "password",
                        autocomplete: "off",
                        spellcheck: "false",
                        "aria-label": "GitHub token",
                        placeholder: "Paste your token",
                        readonly: checking,
                        "aria-busy": checking ? "true" : null,
                        "aria-invalid": invalid ? "true" : null,
                        "aria-describedby": error ? "token-error" : null,
                    })
                ),
                error && accessLine("token-error", error),
                button(
                    { id: "save-token", class: "btn primary lg wide", "aria-disabled": busy !== null ? "true" : null, "aria-busy": checking ? "true" : null, ...act("save") },
                    checking && keyed("spin", svg("loader-circle", 16, "spin")),
                    saveWords(checking, replacing || state === "refused")
                ),
                finePrint()
            ),
    ];
};

// A token GitHub won't take is red; Drawdy refusing to keep or drop it is amber, the token being fine.
const accessLine = (id: string, error: NonNullable<AccessView["error"]>) =>
    error.fix ? h("div", { id, class: "access-note", role: "alert" }, notice("warn", "triangle-alert", h("p", {}, fixWords(error.text, error.fix)))) : errorLine(id, error.text);

const saveWords = (checking: boolean, renewing: boolean): string => {
    if (checking) return "Checking with GitHub…";
    return renewing ? "Save new token" : "Save token";
};

const resumeWords = (resume: string, editing: boolean, renewing: boolean): string => {
    if (editing) return `Edit the token on GitHub, then go back and try ${resume} again.`;
    return renewing ? `${resume} opens once your new token is saved.` : `${resume} opens once your token is saved.`;
};

const storeNotice = (view: TokenView) => {
    const { state, login, busy } = view.access;
    const loading = busy === "loading";
    const again = button({ id: "recheck", class: "btn", "aria-disabled": loading ? "true" : null, "aria-busy": loading ? "true" : null, ...act("reload") }, loading && keyed("spin", svg("loader-circle", 16, "spin")), loading ? "Checking…" : "Check again");
    if (state === "denied") return h("div", { id: "store-notice" }, notice("warn", "triangle-alert", [h("p", { class: "nt" }, "Turn on Drawdy's key store"), h("p", {}, keyStoreWords())], [again]));
    const words = login ? "Sign in to Drawdy to use your token. It's kept in your Drawdy account." : "Sign in to Drawdy to add a token. It's kept in your Drawdy account.";
    return h("div", { id: "store-notice" }, notice("warn", "log-in", h("p", {}, words), [again]));
};

const account = (view: TokenView, { blocked, replacing, form, removing }: { blocked: boolean; replacing: boolean; form: boolean; removing: boolean }) => {
    const { state, login, busy, error } = view.access;
    const refused = state === "refused";
    const sees = view.repositories === null ? "Reads PRs in the repositories you picked on GitHub." : `Sees ${plural(view.repositories, "repository", "repositories")}.`;
    const left = state === "saved" && !replacing && view.requests?.ofToken ? `${count(view.requests.left)} of ${count(view.requests.limit)} requests left.` : null;
    const actions = removing
        ? [confirm(["Remove from Drawdy?"], { label: "Remove the token from Drawdy", act: "remove-yes" }, { label: "Keep the token", act: "remove-no" }, { yes: "remove-yes", no: "remove-no" })]
        : [
              // Replace has nothing to open when the form shows on its own.
              !(form && !replacing) && button({ id: "replace", class: "btn", ...act("replace") }, replacing ? "Cancel" : "Replace"),
              button({ id: "remove", class: "btn", disabled: busy !== null, ...act("remove") }, "Remove"),
          ];
    return h(
        "div",
        { id: "account", class: cx("account-card", blocked && "known") },
        h("span", { class: cx("tile", !blocked && (refused ? "warn" : "saved")) }, svg(refused && !blocked ? "triangle-alert" : "key-round", 16)),
        h(
            "div",
            {},
            h("p", { class: "who" }, login ? `@${login}` : "Your token"),
            !blocked && h("p", { class: "what", "data-key": "what" }, refused ? "GitHub refused this token. It may have expired or been revoked." : sees, left && [h("br", { "data-key": "br" }), left])
        ),
        !blocked && h("div", { class: "acts", "data-key": "acts" }, actions),
        // Why removing failed shows in the card; why saving failed, under the field.
        error && !form && accessLine("account-error", error)
    );
};

const topic = (id: string, heading: string, open: boolean, ...body: Child[]) =>
    h(
        "section",
        { class: "topic", "data-key": id },
        h("h2", {}, button({ id: `topic-${id}`, class: "topic-head", "aria-expanded": String(open), "aria-controls": `topic-${id}-body`, ...act("topic", id) }, h("span", {}, heading), svg(open ? "chevron-up" : "chevron-down", 16))),
        h("div", { id: `topic-${id}-body`, class: "topic-body", hidden: !open }, body)
    );

const point = (...children: Child[]) => h("li", {}, ...children);

const guide = (topics: readonly string[], strip: Child): Child[] => [
    header("Back to GitHub token", h("span", { id: "token-title", class: "t" }, "Token guide")),
    strip,
    h(
        "div",
        { id: "guide-body", class: "guide scroll" },
        h("p", { class: "lead-text" }, "PR Blackboard only reads PRs. Its token needs read access to the repositories you review, and nothing else."),
        topic(
            "create",
            "Create a token",
            topics.includes("create"),
            h(
                "ol",
                { class: "steps-howto", role: "list" },
                point(h("span", {}, h("b", {}, "Open this link"), " in your browser. GitHub's form opens with the name and permissions filled in:"), copyBox("guide-url", TEMPLATE_URL, "Copy the link", true)),
                point(h("span", {}, h("b", {}, "Expiration:"), " 30 days or less. When it expires, create a new one.")),
                point(h("span", {}, h("b", {}, "Resource owner:"), " your account, or the organization that owns the repositories.")),
                point(h("span", {}, h("b", {}, "Repository access:"), " Only select repositories. Pick the ones you review.")),
                point(h("span", {}, h("b", {}, "Permissions:"), " these three. The link sets the first two, and GitHub adds the last one."), scopes()),
                point(h("span", {}, h("b", {}, "Generate token"), ", then copy it. GitHub shows it only once.")),
                point(h("span", {}, "Back in the panel, paste it into the field. It saves when you paste."))
            ),
            h("p", { class: "aside" }, "To find the form yourself: Settings › Developer settings › Personal access tokens › Fine-grained tokens › Generate new token.")
        ),
        topic(
            "orgs",
            "Organizations",
            topics.includes("orgs"),
            h(
                "ul",
                { class: "points", role: "list" },
                point("A token covers one resource owner, so PR Blackboard reads one account or organization at a time."),
                point("If the organization uses SSO, sign in with SSO on GitHub before you create the token."),
                point("Some organizations must approve a token first. Until they do, it reads public repositories only."),
                point("If the organization isn't listed under Resource owner, it doesn't allow fine-grained tokens. Ask an organization owner.")
            )
        ),
        topic(
            "security",
            "Security",
            topics.includes("security"),
            h(
                "ul",
                { class: "points", role: "list" },
                point("Read-only permissions can't change anything. A leaked token can still read the repositories you picked, so pick only the ones you need."),
                point("PR Blackboard accepts fine-grained tokens only. Classic tokens can't be read-only for private repositories."),
                point("Your token is kept encrypted in your Drawdy account. Other extensions can't read it, and it's sent only to GitHub."),
                point(h("b", {}, "Remove"), " only takes the token out of Drawdy. To stop it working, delete it on GitHub:", copyBox("guide-tokens-security", TOKENS_URL, "Copy the link to your tokens"))
            )
        ),
        topic(
            "troubleshoot",
            "Troubleshooting",
            topics.includes("troubleshoot"),
            h(
                "ul",
                { class: "points", role: "list" },
                point(h("b", {}, "PR not found:"), " the token can't see that repository. On GitHub, add the repository to your token, or wait for the organization to approve the token."),
                point(h("b", {}, "Token can't read PRs:"), " the token lacks ", scope("Pull requests"), ". Add it on GitHub."),
                point(h("b", {}, "Token can't read the files:"), " the token lacks ", scope("Contents"), ". Add it on GitHub."),
                point(h("b", {}, "GitHub refused your token:"), " it expired or was revoked. Create a new token and replace the old one."),
                point(h("b", {}, "SSO sign-in needed:"), " sign in with SSO on GitHub, then create a new token and replace the old one."),
                point("Your tokens on GitHub:", copyBox("guide-tokens-troubleshoot", TOKENS_URL, "Copy the link to your tokens"))
            )
        )
    ),
];
