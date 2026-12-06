/** Times in the panel's words, in the reader's own time zone. */

import { plural } from "../../lib/core/text.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** `Nov 27`, or `Nov 27, 2025` from another year. */
const dateOf = (date: Date, now: number): string => {
    const sameYear = date.getFullYear() === new Date(now).getFullYear();
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
};

/** Calendar days from `date` to `now`: 1 for any time yesterday. Rounded, so a daylight-saving day still counts as one. */
const daysBetween = (date: Date, now: number): number => {
    const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    return Math.round((midnight(new Date(now)) - midnight(date)) / DAY);
};

/** How long ago `iso` was: `just now`, `12 minutes ago`, `3 hours ago`, `yesterday`, `4 days ago`, then the date. */
export const ago = (iso: string, now: number): string => {
    const date = new Date(iso);
    const since = now - date.getTime();
    if (since < MINUTE) return "just now";
    if (since < HOUR) return `${plural(Math.floor(since / MINUTE), "minute")} ago`;
    if (since < DAY) return `${plural(Math.floor(since / HOUR), "hour")} ago`;
    const days = daysBetween(date, now);
    if (days <= 1) return "yesterday";
    return days < 7 ? `${days} days ago` : dateOf(date, now);
};

/** A time of day as the reader's clock shows it: `3:40 PM`. */
export const clockOf = (ms: number): string => new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
