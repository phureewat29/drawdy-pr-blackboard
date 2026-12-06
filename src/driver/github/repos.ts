/**
 * The token's repositories (`repo-list.ts`) and the PRs of the repository the reader goes into (`repo-prs.ts`). A list
 * stays fresh for a minute; after it, its rows stay on screen while it is read again, and only a change of token drops
 * them. An answer to a request that a newer one, or a change of token, replaced is dropped.
 */

import type { Github, GithubFailure } from "../../lib/github/github.ts";
import type { AccessView, RepoList, RepoPage } from "../../shared/protocol.ts";
import type { Listed } from "./pages.ts";
import { createRepoList } from "./repo-list.ts";
import { createRepoPrs, type Group } from "./repo-prs.ts";
import { listAnnotationOf } from "../report/words.ts";

export type Repos = {
    /** The start view's list: null with no token that works, which shows the examples or the token's fix. */
    list: () => RepoList | null;
    /** Reads the list when it is older than a minute, as `reload` reads it. */
    refresh: () => Promise<Listed>;
    /**
     * Reads the list at once. The rows read before stay on screen until the answer comes; when it fails they stay,
     * still to be read again, and GitHub's failure comes back for the panel to say why.
     */
    reload: () => Promise<Listed>;
    /** Goes into a repository: its lists as they were within a minute, else read again, as `refresh` reads. */
    enter: (owner: string, name: string) => Promise<Listed>;
    /** A repository's page as read so far: its PRs loading until the first answer for it comes. */
    page: (owner: string, name: string) => RepoPage;
    /** Try again on a list: the request that failed with its rows kept, else the list read again from its first page. */
    retry: (list: "repos" | "repo") => Promise<Listed>;
    /** That list's next page, or GitHub's failure; the rows already shown stay. */
    more: (list: "repos" | Group) => Promise<Listed>;
    /** Forgets every list, so the next read shows loading: the token changed or went, and another may see other repositories. */
    clear: () => void;
};

export const createRepos = (deps: { github: Pick<Github, "repos" | "repoPrs">; access: () => AccessView; changed: () => void; now?: () => number }): Repos => {
    const { github, access, changed, now = Date.now } = deps;
    const failureOf = (failure: GithubFailure) => {
        console.warn("[pr-blackboard] couldn't list from GitHub", failure);
        return listAnnotationOf(failure, { now: now(), access: access() });
    };
    const repos = createRepoList({ github, access, changed, now, failureOf });
    const prs = createRepoPrs({ github, changed, now, failureOf, known: repos.find });

    return {
        list: repos.list,
        refresh: repos.refresh,
        reload: repos.reload,
        enter: prs.enter,
        page: prs.page,
        retry: (which) => (which === "repos" ? repos.retry() : prs.retry()),
        more: (which) => (which === "repos" ? repos.more() : prs.more(which)),
        clear: () => {
            repos.clear();
            prs.clear();
            changed();
        },
    };
};
