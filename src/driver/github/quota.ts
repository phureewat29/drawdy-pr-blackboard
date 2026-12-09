import { GRAPHQL, HOSTS, HOURLY, rateLimitOf, type Fetch, type Quota } from "../../lib/github/github.ts";

/** Requests a private PR's open leaves the token: for View file, and the next open's PR and file list. */
const KEPT_REQUESTS = 20;

/** How many requests a private PR's files may take: what the token has left this hour, less those kept. Null when unknown. */
export const readsLeft = (quota: Quota | null): number | null => (quota ? Math.max(0, quota.left - KEPT_REQUESTS) : null);

/** `fetch`, reading the quota off every answer from GitHub's API: what an open costs shows on the loading view. `forget` drops it when the token changes, which changes the quota. */
export const watchQuota = (fetch: Fetch): { fetch: Fetch; quota: () => Quota | null; forget: () => void } => {
    const seen: { quota: Quota | null } = { quota: null };
    return {
        fetch: async (url, init) => {
            const res = await fetch(url, init);
            // GraphQL's quota is a bucket of its own: its count isn't the hourly one an open spends.
            if (!url.startsWith(HOSTS.api) || url.startsWith(GRAPHQL)) return res;
            const { left, limit, resetAt } = rateLimitOf(res);
            // An answer that gives no count, such as a failure before GitHub counted it, leaves the last one.
            if (left !== null) seen.quota = { left, limit: limit ?? HOURLY.none, resetAt: resetAt ?? 0 };
            return res;
        },
        quota: () => seen.quota,
        forget: () => {
            seen.quota = null;
        },
    };
};
