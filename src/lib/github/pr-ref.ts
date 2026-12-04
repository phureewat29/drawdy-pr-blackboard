/** The panel parses what the reader types with these, so they stay apart from the GitHub client and its checks. */

export type PrRef = { owner: string; name: string; number: number };

type RepoRef = { owner: string; name: string };

const NAME = "[A-Za-z0-9_.-]+";
const IS_NAME = new RegExp(`^${NAME}$`);
const PR_LINK = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#].*)?$/i;
const PR_TAG = /^([^/\s#]+)\/([^/\s#]+)#(\d+)$/;
const REPO = new RegExp(`^(?:(?:https?://)?(?:www\\.)?github\\.com/)?(${NAME})/(${NAME})/?$`, "i");

// A link to any tab of the PR, with or without the scheme, or `owner/repo#123`.
export const parsePrUrl = (text: string): PrRef | null => {
    const trimmed = text.trim();
    const m = PR_LINK.exec(trimmed) ?? PR_TAG.exec(trimmed);
    if (!m || !IS_NAME.test(m[1]) || !IS_NAME.test(m[2])) return null;
    const number = Number(m[3]);
    return Number.isSafeInteger(number) && number > 0 ? { owner: m[1], name: m[2], number } : null;
};

// `owner/name`, or its link with or without the scheme, `.git` dropped.
export const parseRepoUrl = (text: string): RepoRef | null => {
    const m = REPO.exec(text.trim());
    return m ? { owner: m[1], name: m[2].replace(/\.git$/i, "") } : null;
};

export const shortRef = (ref: PrRef): string => `${ref.owner}/${ref.name}#${ref.number}`;

// The key a PR is filed under.
export const prKey = (ref: PrRef): string => shortRef(ref).toLowerCase();
