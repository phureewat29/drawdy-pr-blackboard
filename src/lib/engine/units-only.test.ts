import { describe, expect, it } from "@jest/globals";
import { testParse } from "../../test/parser.ts";
import { present, valueOf } from "../../test/result.ts";
import { calls, loaded } from "../../test/suite.ts";
import type { PrFile, PrInfo } from "../github/github.ts";
import { analyse } from "../pipeline/analyse.ts";

const pr: PrInfo = {
    ref: { owner: "o", name: "r", number: 1 },
    url: "https://github.com/o/r/pull/1",
    title: "Cards, no lines",
    body: "",
    author: "a",
    state: "open",
    headSha: "h",
    headRepo: "o/r",
    private: false,
    additions: 0,
    deletions: 0,
    changedFiles: 0,
};

const added = (files: ReadonlyMap<string, string>): PrFile[] =>
    [...files].map(([path, text]) => {
        const lines = text.replace(/\n$/, "").split("\n");
        return { path, status: "added", additions: lines.length, deletions: 0, patch: `@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join("\n")}` };
    });

const SCALA = "object Main:\n  def helper(): Int = 1\n\n  def run(): Int = helper()\n";
const FILES = new Map([
    ["app/app.py", "from util import helper\n\ndef run():\n    return helper()\n\ndef other():\n    return run()\n"],
    ["app/util.py", "def helper():\n    return 1\n"],
    ["src/net.c", "static int helper(void)\n{\n    return 1;\n}\n\nint run(void)\n{\n    return helper();\n}\n"],
    ["src/wallet.cpp", "namespace wallet {\nint helper() { return 1; }\n\nint run() { return helper(); }\n}\n"],
    ["src/Main.scala", SCALA],
    ["src/Plan.hs", "module Plan where\n\nhelper :: Int\nhelper = 1\n\nrun :: Int\nrun = helper + 1\n"],
]);

const read = async (path: string) => FILES.get(path) ?? null;

const UNITS_ONLY = /\.(cpp|scala|hs)$/;

describe("A language read for its units alone", () => {
    const built = loaded(async () => (await valueOf(analyse(pr, added(FILES), read, testParse))).review);

    it("gives each changed declaration a card of its own", () => {
        // Line patterns alone would give `wallet.cpp` and `Plan.hs` one card each, and call Scala's object `class Main`.
        expect(built().pins.filter((p) => p.path && UNITS_ONLY.test(p.path)).map((p) => `${p.path} ${p.name}`)).toEqual([
            "src/wallet.cpp helper()",
            "src/wallet.cpp run()",
            "src/Main.scala object Main",
            "src/Main.scala Main.helper()",
            "src/Main.scala Main.run()",
            "src/Plan.hs helper",
            "src/Plan.hs run",
            "src/wallet.cpp wallet.cpp, other lines",
            "src/Plan.hs Plan.hs, other lines",
        ]);
    });

    it("resolves no name in its files, and no other language's name resolves into them", () => {
        const review = built();
        const card = new Map(review.pins.map((p) => [p.id, `${p.path} ${p.name}`]));
        // Every unit is a card, so any name resolved from or into one would be a line here; only C's and Python's stand.
        expect(review.links.map((l) => `${card.get(l.from)} -> ${card.get(l.to)} ${l.kind} ${l.rows.join(",")}`)).toEqual([
            "app/app.py run() -> app/util.py helper() calls 4",
            "app/app.py other() -> app/app.py run() calls 7",
            "app/app.py app.py imports -> app/util.py helper() imports 1",
            "src/net.c run() -> src/net.c helper() calls 8",
        ]);
    });

    it("reads no test file of its own, which would link nothing, and names its cases from its diff", async () => {
        const test: [string, string] = ["src/test/scala/CallSpec.scala", 'class CallSpec extends AnyFlatSpec:\n  "headersCanBeLarge" in {\n  }\n'];
        const all = new Map([...FILES, test]);
        const asked = calls(async (path: string) => all.get(path) ?? null);
        const { review } = await valueOf(analyse(pr, added(new Map([["src/Main.scala", SCALA], test])), asked, testParse));
        expect(asked.calls.map(([path]) => path)).toEqual(["src/Main.scala"]);
        expect(review.pins.filter((p) => p.kind === "test").map((p) => p.name)).toEqual(["CallSpec.scala"]);
        expect(present(review.files.find((f) => f.role === "test"), "the test file").cases.map((c) => c.name)).toEqual(["headersCanBeLarge"]);
    });
});
