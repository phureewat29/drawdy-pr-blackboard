/** The panel parses what the reader types with these, so they stay apart from the GitHub client and its checks. */

export type PrRef = { owner: string; name: string; number: number };

type RepoRef = { owner: string; name: string };

const NAME = "[A-Za-z0-9_.-]+";
// An account name: letters, digits and hyphens, so `github.com/acme` isn't a repository.
const OWNER = "[A-Za-z0-9-]+";
const IS_NAME = new RegExp(`^${NAME}$`);
const PR_LINK = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#].*)?$/i;
const PR_TAG = /^([^/\s#]+)\/([^/\s#]+)#(\d+)$/;
const REPO_NAME = new RegExp(`^(${OWNER})/(${NAME})/?$`);
// Any page of the repository: its PRs, a branch, a file, a tab.
const REPO_LINK = new RegExp(`^(?:https?://)?(?:www\\.)?github\\.com/(${OWNER})/(${NAME})(?:[/?#].*)?$`, "i");
const REPO_CLONE = new RegExp(`^(?:ssh://)?git@github\\.com[:/](${OWNER})/(${NAME})/?$`, "i");
// GitHub's own pages with an `owner/name` path; no account may take these names.
const ROUTES = new Set(["apps", "collections", "enterprises", "features", "issues", "marketplace", "notifications", "organizations", "orgs", "pulls", "settings", "sponsors", "topics", "users"]);

// A link to any tab of the PR, with or without the scheme, or `owner/repo#123`.
export const parsePrUrl = (text: string): PrRef | null => {
    const trimmed = text.trim();
    const m = PR_LINK.exec(trimmed) ?? PR_TAG.exec(trimmed);
    if (!m || !IS_NAME.test(m[1]) || !IS_NAME.test(m[2])) return null;
    const number = Number(m[3]);
    return Number.isSafeInteger(number) && number > 0 ? { owner: m[1], name: m[2], number } : null;
};

// `owner/name`, a link to any page of it with or without the scheme, or its clone address; `.git` dropped.
export const parseRepoUrl = (text: string): RepoRef | null => {
    const trimmed = text.trim();
    const m = REPO_NAME.exec(trimmed) ?? REPO_LINK.exec(trimmed) ?? REPO_CLONE.exec(trimmed);
    if (!m || ROUTES.has(m[1].toLowerCase())) return null;
    const name = m[2].replace(/\.git$/i, "");
    return name ? { owner: m[1], name } : null;
};

// GitHub's owner and repository names ignore case.
export const sameRepo = (r: RepoRef, owner: string, name: string): boolean => r.owner.toLowerCase() === owner.toLowerCase() && r.name.toLowerCase() === name.toLowerCase();

export const shortRef = (ref: PrRef): string => `${ref.owner}/${ref.name}#${ref.number}`;

// The key a PR is filed under.
export const prKey = (ref: PrRef): string => shortRef(ref).toLowerCase();
