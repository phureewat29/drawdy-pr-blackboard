import { describe, expect, it } from "@jest/globals";
import { parsePatch } from "./diff.ts";

const PATCH = ["@@ -10,4 +10,5 @@ function f() {", " a", "-b", "-c", "+B", "+C", "+D", " e", "\\ No newline at end of file"].join("\n");

describe("parsePatch", () => {
    const [hunk] = parsePatch(PATCH);

    it("numbers both sides and keeps GitHub's context", () => {
        expect(hunk).toMatchObject({ oldStart: 10, newStart: 10, newEnd: 14, oldEnd: 13 });
        expect(hunk.lines.map((l) => [l.t, l.o, l.n])).toEqual([
            ["ctx", 10, 10],
            ["del", 11, undefined],
            ["del", 12, undefined],
            ["add", undefined, 11],
            ["add", undefined, 12],
            ["add", undefined, 13],
            ["ctx", 13, 14],
        ]);
    });

    it("places deleted lines where the next head line is", () => {
        expect(hunk.lines.filter((l) => l.t === "del").map((l) => l.at)).toEqual([11, 11]);
    });

    it("skips what comes before the first hunk, and places a deletion run between additions or at a hunk's end where the next head line is", () => {
        const hunks = parsePatch(["diff --git a/f b/f", "@@ -1,2 +1,1 @@", " a", "-b", "@@ -8,2 +7,0 @@", "-x", "-y", "@@ -20,2 +20,3 @@", "+p", "-q", "-r", "+s", "+t"].join("\n"));
        expect(hunks.map((h) => [h.newEnd, h.oldEnd, h.lines.map((l) => l.at)])).toEqual([
            [1, 2, [1, 2]],
            [6, 9, [7, 7]],
            [22, 21, [20, 21, 21, 21, 22]],
        ]);
    });
});
