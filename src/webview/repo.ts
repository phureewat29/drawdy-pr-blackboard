import type { AccessView, Page, PrRow, RepoPage, RepoView } from "../shared/protocol.ts";
import { act, header, sr, where } from "./controls.ts";
import { cx, h, type Child } from "./dom.ts";
import { field } from "./field.ts";
import { label, list, listError, listState, moreRow, row, skeleton, tallyOf, typedRow } from "./lists.ts";
import { failureMark, fixActions, fixWords } from "./notices.ts";
import { STATE_NAMES, stateMark, title } from "./pr.ts";
import { filterWords, readFilter } from "./typed.ts";
import { errorShown, type Ui } from "./ui.ts";

export const repoScreen = (view: RepoView, ui: Ui): Child[] => {
    const { repo } = view;
    const shown = errorShown(view, ui);
    const error = shown?.on === "field" ? shown.text : null;
    return [
        header("Back to repositories", where(`${repo.owner}/${repo.name}`, repo.private)),
        field({ icon: "search", placeholder: "Filter, or type a PR number", label: "Filter PRs, or type a PR number", value: ui.filter, error }),
        prs(repo, view.access, ui.filter, shown && shown.on !== "field" ? listError(shown) : null),
    ];
};

/** `line`: why a read again or a next page failed, over the rows. */
const prs = (repo: RepoPage, access: AccessView, filter: string, line: Child): Child[] => {
    const all = repo.prs;
    const name = `${repo.owner}/${repo.name}`;
    const typed = readFilter(filter);
    const loaded = all.status === "ready" ? [...all.open.rows, ...all.closed.rows] : [];
    // A PR link, or a number no loaded row has, opens from a row of its own, whatever state the list is in.
    if (typed.kind === "pr") return typedList("PR link", `Open ${typed.label}`, typed.label, line);
    if (typed.kind === "number" && !loaded.some((pr) => pr.number === typed.number)) return typedList("PR number", `Open ${name}#${typed.number}`, `${name}#${typed.number}`, line);
    if (all.status === "loading") return [h("div", { class: "scroll" }, skeleton(6, true, h("div", { class: "group ghost", "data-key": "ghost", "aria-hidden": "true" }, "Open")))];
    if (all.status === "failed") return [line, listState({ tone: "bad", mark: failureMark(all.failure.offline), heading: all.failure.title, words: fixWords(all.failure.detail, all.failure.fix), actions: fixActions(all.failure, access, act("reload")) })];
    if (all.open.total === 0 && all.closed.total === 0) return [line, listState({ tone: "", mark: "git-pull-request", heading: "No PRs yet", words: `${name} has no open or closed PRs.` })];
    const words = filterWords(typed);
    const exact = typed.kind === "number" ? typed.number : null;
    const matches = (pr: PrRow) => !words || [`#${pr.number}`, pr.author, pr.title.map((s) => s.text).join("")].some((text) => text.toLowerCase().includes(words));
    // With text in the field, Enter opens the first row, or the PR with the number typed.
    const enter = words ? (loaded.find((pr) => pr.number === exact) ?? loaded.find(matches)) : undefined;
    const group = (heading: string, page: Page<PrRow>, more: "open" | "closed") => {
        const shown = page.rows.filter(matches);
        const tally = tallyOf(page, words ? shown.length : null);
        return [
            h("li", { class: "group", "data-key": `group:${more}` }, heading, " ", h("span", { class: "num" }, tally)),
            shown.map((pr) => prRow(name, pr, pr === enter)),
            page.more && moreRow(more, page.more, "Show more", `Show more ${more} PRs`),
        ];
    };
    return [line, h("div", { class: "scroll" }, h("h2", { id: "list-label", class: "sr" }, `PRs in ${name}`), list(group("Open", all.open, "open"), group("Closed", all.closed, "closed")))];
};

const typedList = (words: string, opens: string, ref: string, line: Child) => [label(words), line, h("div", { class: "scroll" }, list(typedRow("git-pull-request", opens, act("open", ref))))];

const prRow = (repo: string, pr: PrRow, enter: boolean) =>
    row(
        `pr:${pr.number}`,
        { class: cx("row", enter && "active"), "data-enter": enter, ...act("open", `${repo}#${pr.number}`) },
        h("span", { class: "lead" }, stateMark(pr.state)),
        h("span", { class: "title" }, sr(`${STATE_NAMES[pr.state]}: `), title(pr.title)),
        h(
            "span",
            { class: "meta" },
            [`#${pr.number}`, pr.state === "draft" && h("span", { class: "draft-word", "data-key": "draft" }, "Draft"), pr.author, pr.when]
                .filter(Boolean)
                .flatMap((part, i) => (i > 0 ? [h("span", { class: "dot", "aria-hidden": "true" }, "·"), part] : [part]))
        )
    );
