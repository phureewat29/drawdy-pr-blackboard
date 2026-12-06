import { describe, expect, it } from "@jest/globals";
import { ago, clockOf } from "./when.ts";

/** Noon on Dec 6, 2026, in the reader's own time zone, as every time below. */
const NOW = new Date(2026, 11, 6, 12, 0).getTime();
const local = (year: number, month: number, day: number, hour: number, minute: number, second = 0) => new Date(year, month, day, hour, minute, second).toISOString();

describe("times in the panel's words", () => {
    it.each([
        ["a time in the future, from a clock ahead of the reader's", local(2026, 11, 6, 12, 3), "just now"],
        ["under a minute", local(2026, 11, 6, 11, 59, 30), "just now"],
        ["a minute", local(2026, 11, 6, 11, 59), "1 minute ago"],
        ["12 minutes", local(2026, 11, 6, 11, 48), "12 minutes ago"],
        ["an hour", local(2026, 11, 6, 11, 0), "1 hour ago"],
        ["3 hours", local(2026, 11, 6, 9, 0), "3 hours ago"],
        ["23 hours, yesterday by the calendar", local(2026, 11, 5, 13, 0), "23 hours ago"],
        ["yesterday morning", local(2026, 11, 5, 8, 0), "yesterday"],
        ["the day before at midnight", local(2026, 11, 4, 0, 0), "2 days ago"],
        ["4 days", local(2026, 11, 2, 18, 0), "4 days ago"],
        ["6 days", local(2026, 10, 30, 12, 0), "6 days ago"],
        ["a week", local(2026, 10, 29, 12, 0), "Nov 29"],
        ["this year", local(2026, 10, 27, 9, 0), "Nov 27"],
        ["another year", local(2025, 10, 27, 9, 0), "Nov 27, 2025"],
    ])("say %s ago as %s", (_what, iso, words) => {
        expect(ago(iso, NOW)).toBe(words);
    });

    it("give a time of day on the reader's clock", () => {
        expect(clockOf(new Date(2026, 11, 6, 15, 40).getTime())).toMatch(/^(3:40\s?PM|15:40)$/);
    });
});
