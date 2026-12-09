import { uniq } from "../vendor/es-toolkit.ts";
import { count, plural } from "../lib/core/text.ts";
import type { IconName } from "../lib/render/icons.ts";
import type { AccessView, Example, PanelView, RepoList, RepoRow, Requests, StartView } from "../shared/protocol.ts";
import { act, button, copyBox } from "./controls.ts";
import { cx, h, keyed, svg, type Child } from "./dom.ts";
import { field } from "./field.ts";
import { enterKey, label, list, listError, listState, moreRow, row, skeleton, tallyOf, typedRow } from "./lists.ts";
import { failureMark, fixActions, fixWords, keyStoreWords, notice, type Tone } from "./notices.ts";
import { title } from "./pr.ts";
import { TOKENS_URL } from "./token.ts";
import { sameRepo } from "../lib/github/pr-ref.ts";
import { filterWords, readTyped, type Typed } from "./typed.ts";
import { errorShown, type Ui } from "./ui.ts";

/** A token the reader must act on before its repositories show. */
const held = ({ state, login }: AccessView) => state === "refused" || ((state === "signed-out" || state === "denied") && login !== null);

/** With no repositories to find in, Enter and a paste open whatever was typed. */
export const opensAny = (view: PanelView) => view.phase === "start" && (view.repos === null || held(view.access));

export const startScreen = (view: StartView, ui: Ui, examples: readonly Example[]): Child[] => {
    const finding = !opensAny(view);
    const shown = errorShown(view, ui);
    const error = shown?.on === "field" ? shown.text : null;
    // Drawdy refusing a command goes above the list's label, as it isn't about the list; any other error under it.
    const refused = shown?.on === "notice" ? listError(shown) : null;
    const line = shown && shown.on !== "field" && !refused ? listError(shown) : null;
    return [
        field(
            finding
                ? { icon: "search", placeholder: "Paste a PR link or find a repository", label: "PR link or repository", value: ui.text, error }
                : { icon: "link", placeholder: "Paste a GitHub PR link", label: "GitHub PR link", value: ui.text, error }
        ),
        refused,
        listOf(view, readTyped(ui.text), examples, line),
        footer(view.access, view.requests),
    ];
};

const listOf = (view: StartView, typed: Typed, examples: readonly Example[], line: Child): Child[] => {
    if (held(view.access)) return [line, tokenState(view.access)];
    return view.repos ? repositories(view.repos, view.access, typed, line) : exampleList(examples, line);
};

const exampleList = (examples: readonly Example[], line: Child) => [
    label("Examples"),
    line,
    h(
        "div",
        { class: "scroll" },
        list(
            examples.map((e) =>
                row(
                    `ex:${e.shortRef}`,
                    { title: e.url, ...act("open", e.url) },
                    h("span", { class: "lead" }, h("span", { class: "swatch", style: `--c: ${e.colour}` })),
                    h("span", { class: "title" }, title(e.title)),
                    h("span", { class: "meta" }, e.shortRef)
                )
            )
        )
    ),
];

const tokenState = ({ state, busy }: AccessView) => {
    const checking = busy === "loading";
    const again = button({ class: "btn", "aria-busy": checking ? "true" : null, "aria-disabled": checking ? "true" : null, ...act("reload") }, checking && keyed("spin", svg("loader-circle", 16, "spin")), checking ? "Checking…" : "Check again");
    if (state === "refused")
        return listState({
            tone: "warn",
            mark: "triangle-alert",
            heading: "GitHub refused your token",
            words: "It may have expired or been revoked. Replace it to see your repositories. Public PRs still open from a link.",
            actions: [button({ class: "btn primary", ...act("token") }, "Replace token")],
        });
    if (state === "signed-out")
        return listState({ tone: "warn", mark: "log-in", heading: "Sign in to Drawdy", words: "Your GitHub token is kept in your Drawdy account. Sign in to see your repositories.", actions: [again] });
    return listState({ tone: "warn", mark: "triangle-alert", heading: "Turn on Drawdy's key store", words: keyStoreWords(), actions: [again] });
};

/** `line`: why a read again or a next page failed, under the label. */
const repositories = (repos: RepoList, access: AccessView, typed: Typed, line: Child): Child[] => {
    const head =
        repos.status === "ready" &&
        repos.notice &&
        h("div", { class: "notice-wrap", "data-key": "notice" }, notice("bad", "circle-x", [h("p", { class: "nt" }, repos.notice.title), h("p", {}, fixWords(repos.notice.detail, repos.notice.fix))], fixActions(repos.notice, access, act("reload"))));
    return [head, typedOpens(typed, repos.status === "ready" ? repos.rows : [], line) ?? repoList(repos, access, typed, line)];
};

// A typed PR link or repository opens from a row of its own, whatever state the list is in; a listed repository by its name on GitHub.
const typedOpens = (typed: Typed, listed: readonly RepoRow[], line: Child): Child[] | null => {
    if (typed.kind === "pr") return [label("PR link"), line, h("div", { class: "scroll" }, list(typedRow("git-pull-request", `Open ${typed.label}`, act("open", typed.label))))];
    if (typed.kind !== "repo") return null;
    const repo = listed.find((r) => sameRepo(r, typed.owner, typed.name)) ?? typed;
    const name = `${repo.owner}/${repo.name}`;
    return [label("Repository"), line, h("div", { class: "scroll" }, list(typedRow("book-marked", `Open ${name}`, act("repo", name))))];
};

const repoList = (repos: RepoList, access: AccessView, typed: Typed, line: Child): Child[] => {
    if (repos.status === "loading") return [label("Repositories", undefined, "Open PRs"), line, skeleton(9), h("span", { class: "grow", "data-key": "grow" })];
    if (repos.status === "failed")
        return [
            line,
            listState({ tone: "bad", mark: failureMark(repos.failure.offline), heading: repos.failure.title, words: fixWords(repos.failure.detail, repos.failure.fix), actions: fixActions(repos.failure, access, act("reload")) }),
        ];
    if (repos.total > 0) return repoRows(repos, access.login, typed, line);
    return [
        line,
        listState({
            tone: "",
            mark: "folder-git-2",
            heading: "No repositories",
            words: "Your token can't see any repositories yet. On GitHub, add the ones you review to it, or wait for the organization to approve it:",
            extra: h("div", { class: "copy-wrap", "data-key": "copy" }, copyBox("repos-url", TOKENS_URL, "Copy the link to your tokens")),
            actions: [button({ class: "btn", ...act("reload") }, "Check again")],
        }),
    ];
};

const repoRows = (repos: Extract<RepoList, { status: "ready" }>, login: string | null, typed: Typed, line: Child) => {
    const owners = uniq(repos.rows.map((r) => r.owner));
    const several = owners.length > 1;
    const words = filterWords(typed);
    const shown = words ? repos.rows.filter((r) => (several ? `${r.owner}/${r.name}` : r.name).toLowerCase().includes(words)) : repos.rows;
    const more = repos.more && moreRow("repos", repos.more, "Show more repositories", "Show more repositories");
    const tally = tallyOf(repos, words ? shown.length : null);
    const named = whose(owners, login);
    const counts = repos.rows.some((r) => r.open !== null);
    if (words && shown.length === 0)
        return [
            label(named, tally),
            line,
            h("div", { class: "scroll" }, h("p", { class: "nomatch", "data-key": "nomatch" }, "No repository matches ", h("b", {}, typed.kind === "words" ? typed.words : words), ". Paste a PR link to open any PR."), more && list(more)),
        ];
    return [
        label(named, tally, counts && !repos.notice ? "Open PRs" : undefined, Boolean(words)),
        line,
        h("div", { class: "scroll" }, list(shown.map((r, i) => repoRow(r, several, Boolean(words), Boolean(words) && i === 0)), more)),
    ];
};

const openWords = (open: number) => (open === 0 ? "no open PRs" : plural(open, "open PR"));

const whose = (owners: readonly string[], login: string | null): Child => {
    if (owners.length > 1) return "Repositories";
    return owners[0] === login ? "Your repositories" : ["Repositories in ", h("b", {}, owners[0])];
};

const repoRow = (r: RepoRow, several: boolean, filtering: boolean, enter: boolean) => {
    const prs = r.open === null ? null : openWords(r.open);
    return row(
        `repo:${r.owner}/${r.name}`,
        {
            class: cx("row one", enter && "active"),
            "aria-label": [`${several ? `${r.owner}/` : ""}${r.name}`, r.private ? "private" : "public", prs].filter(Boolean).join(", "),
            "data-enter": enter,
            ...act("repo", `${r.owner}/${r.name}`),
        },
        h("span", { class: "lead" }, svg(r.private ? "lock" : "book-marked", 15)),
        h("span", { class: "title" }, several && h("span", { class: "owner", "data-key": "owner" }, `${r.owner}/`), r.name),
        h(
            "span",
            { class: "end" },
            r.open ? [keyed("mark", svg("git-pull-request", 13)), h("span", { class: "count", "data-key": "count", "data-tip": prs }, count(r.open))] : null,
            filtering && h("span", { class: "slot", "data-key": "slot" }, enter && enterKey())
        )
    );
};

type Foot = { tone: Tone | "saved"; mark: IconName; heading: string; note: string };

const footOf = ({ state, login }: AccessView, requests: Requests | null): Foot => {
    const who = login ? `GitHub token: @${login}` : "GitHub token saved";
    const low = requests?.low === true;
    const left = requests && `${count(requests.left)} of ${count(requests.limit)} requests left`;
    if (state === "refused") return { tone: "warn", mark: "triangle-alert", heading: who, note: "Refused by GitHub" };
    if (state === "signed-out") return login ? { tone: "warn", mark: "log-in", heading: who, note: "Signed out of Drawdy" } : { tone: "", mark: "key-round", heading: "Add a GitHub token", note: "Sign in to Drawdy first" };
    if (state === "denied") return login ? { tone: "warn", mark: "triangle-alert", heading: who, note: "Drawdy's key store is off" } : { tone: "", mark: "key-round", heading: "Add a GitHub token", note: "Turn on Drawdy's key store first" };
    if (state === "saved" && low) return { tone: "warn", mark: "triangle-alert", heading: who, note: `${left}.${requests.resets ? ` Resets at ${requests.resets}.` : ""}` };
    if (state === "saved") return { tone: "saved", mark: "key-round", heading: who, note: left ?? "" };
    if (low) return { tone: "warn", mark: "triangle-alert", heading: "Add a GitHub token", note: `${left}. A token allows 5,000.` };
    return { tone: "", mark: "key-round", heading: "Add a GitHub token", note: "For your repositories and private PRs" };
};

const sentence = (words: string) => (words.endsWith(".") ? words : `${words}.`);

const footer = (access: AccessView, requests: Requests | null) => {
    const { tone, mark, heading, note } = footOf(access, requests);
    return h(
        "footer",
        { class: "foot", "data-key": "foot" },
        button(
            { id: "access", class: "account", "aria-label": [heading, note].filter(Boolean).map(sentence).join(" "), ...act("token") },
            h("span", { class: cx("tile", tone) }, svg(mark, 16)),
            h("span", { class: "words" }, h("span", { class: "t" }, heading), note && h("span", { class: "n", "data-key": "note" }, note)),
            svg("chevron-right", 16)
        )
    );
};
