import { describe, expect, it } from "@jest/globals";
import { present } from "../../test/result.ts";
import { loaded } from "../../test/suite.ts";
import { getOrThrow } from "../core/maps.ts";
import { honoFixture, reviewOf } from "../../test/fixture.ts";
import { crowded, pastTheLimit, syntheticPr, twoThreads } from "../../test/synthetic.ts";
import type { PrFile } from "../github/github.ts";
import { stepsOf } from "./steps.ts";
import { LIMITS } from "./limits.ts";

const small = (heads: Record<string, string>, patches: Record<string, string>) => {
    const { pr } = honoFixture();
    const files: PrFile[] = Object.entries(patches).map(([path, patch]) => ({
        path,
        status: "modified",
        additions: patch.split("\n").filter((l) => l.startsWith("+")).length,
        deletions: patch.split("\n").filter((l) => l.startsWith("-")).length,
        patch,
    }));
    return reviewOf({ pr: { ...pr, changedFiles: files.length }, files, raw: new Map(Object.entries(heads)) });
};

describe("buildReview on hono#5513", () => {
    const review = loaded(() => reviewOf(honoFixture()));
    const nameOf = (id: string) => present(review().pins.find((p) => p.id === id)).name;

    it("pins the PR card, each changed function, the unchanged caller, the tests and the imports", () => {
        expect(review().pins.map((p) => `${p.kind} ${p.name} ${p.lane}`)).toEqual([
            "pr The PR flow",
            "change toError() flow",
            "change compose() flow",
            "change #handleError() flow",
            "change #dispatch() flow",
            "change onError() rest",
            "context fetch() flow",
            "file hono-base.ts imports under",
            "test compose.test.ts under",
            "test hono.test.ts rest",
        ]);
    });

    it("finds one thread from #dispatch(), callers left of what they call", () => {
        expect(review().bands).toEqual([{ entries: ["src/hono-base.ts:411"] }]);
        const columns = Object.fromEntries(review().pins.filter((p) => p.lane === "flow").map((p) => [p.name, p.column]));
        expect(columns).toEqual({ "The PR": 0, "fetch()": 0, "#dispatch()": 1, "#handleError()": 2, "compose()": 2, "toError()": 3 });
    });

    it("links the cards by resolved references, each from the row that makes it, and nothing from the PR card", () => {
        const links = review().links.map((l) => `${l.kind} ${nameOf(l.from)} → ${nameOf(l.to)} @${l.at ?? "-"}`);
        expect(links).toEqual([
            "calls compose() → toError() @57",
            "imports hono-base.ts imports → compose() @7",
            "imports hono-base.ts imports → toError() @7",
            "calls #handleError() → toError() @406",
            "calls #dispatch() → #handleError() @451",
            "calls #dispatch() → compose() @455",
            "context fetch() → #dispatch() @489",
            "tests compose.test.ts → compose() @259",
            "tests hono.test.ts → fetch() @771",
            "tests hono.test.ts → onError() @1474",
        ]);
        expect(present(review().links.find((l) => l.kind === "context")).reads).toBe("calls");
        expect(review().unpinned).toEqual({ functions: 0, files: 0 });
    });

    it("walks the code in board order, eight steps, never the PR card or the unchanged caller", () => {
        expect(stepsOf(review()).map(nameOf)).toEqual([
            "#dispatch()",
            "#handleError()",
            "compose()",
            "toError()",
            "compose.test.ts",
            "hono-base.ts imports",
            "onError()",
            "hono.test.ts",
        ]);
    });

    it("knows how many lines each file it read has at the head commit, for the cards that show a whole file", () => {
        expect(review().files.map((f) => [f.path, f.lines])).toEqual([
            ["src/compose.test.ts", 817],
            ["src/compose.ts", 77],
            ["src/hono-base.ts", 550],
            ["src/hono.test.ts", 3934],
        ]);
        expect(getOrThrow(honoFixture().raw, "src/compose.ts").split("\n")).toHaveLength(78);
    });

    it("links a test only to what it imports and uses, never by its file's name, and a link into the unchanged caller places nothing", () => {
        // hono.test.ts is hono-base.ts's test file, but it never reaches the private #dispatch().
        const tests = review().links.filter((l) => l.from === "test:src/hono.test.ts").map((l) => nameOf(l.to));
        expect(tests).toEqual(["fetch()", "onError()"]);
        expect(present(review().pins.find((p) => p.name === "hono.test.ts")).lane).toBe("rest");
    });
});

describe("buildReview on made-up PRs", () => {
    it("finds two threads, breaks a cycle, hangs a lone change under its file's thread, and sends unlinked docs to the bottom row", async () => {
        const two = await reviewOf(twoThreads());
        const name = (id: string) => present(two.pins.find((x) => x.id === id)).name;
        expect(two.bands.map((b) => b.entries.map(name))).toEqual([["parseOptions()"], ["renderOutput()"]]);
        expect(two.pins.filter((x) => x.kind === "context")).toEqual([]);
        expect(present(two.pins.find((x) => x.name === "padCells()")).column).toBe(3);
        expect(two.links.filter((l) => l.kind === "calls").length).toBe(7);
        expect(two.links.filter((l) => l.kind === "tests").map((l) => `${name(l.from)} → ${name(l.to)}`)).toEqual([
            "options.test.ts → parseOptions()",
            "options.test.ts → normalizeFlag()",
            "render.test.ts → writeBanner()",
        ]);
        expect(two.pins.filter((x) => x.lane === "rest").map((x) => x.name)).toEqual(["README.md", "render.test.ts"]);
        expect(two.pins.find((x) => x.name === "writeBanner()")).toMatchObject({ lane: "under", band: 1 });
        expect(two.pins.find((x) => x.name === "options.test.ts")).toMatchObject({ lane: "under", band: 0 });
    });

    it("lays out whole files when it can't read enough declarations, docs and config linking to nothing", async () => {
        const docs = await small({}, { "README.md": "@@ -1,1 +1,3 @@\n-a\n+b\n+c\n+d", "package.json": "@@ -1,1 +1,1 @@\n-x\n+y" });
        expect(docs.mode).toBe("files");
        expect(docs.bands).toEqual([]);
        expect(docs.links).toEqual([]);
        expect(docs.pins.map((p) => p.name)).toEqual(["The PR", "README.md", "package.json"]);
    });

    it("holds at most the card limit, the PR card included, threads first, and counts the rest on the PR card", async () => {
        const many = await reviewOf(crowded());
        expect(many.pins).toHaveLength(LIMITS.cards);
        expect(many.pins.filter((x) => x.lane === "flow" && x.kind === "change")).toHaveLength(18);
        expect(many.pins.some((x) => x.path?.endsWith(".md"))).toBe(false);
        expect(many.unpinned).toEqual({ functions: 1, files: 16 });
        expect(many.links.every((l) => many.pins.some((p) => p.id === l.from) && many.pins.some((p) => p.id === l.to))).toBe(true);
    });

    it("leaves the 29 functions past the limit off a board, and a dropped file on top of them", async () => {
        const review = await reviewOf(pastTheLimit());
        expect(review.pins.length).toBeLessThanOrEqual(LIMITS.cards);
        expect(review.unpinned).toEqual({ functions: 29, files: 0 });
        expect((await reviewOf(pastTheLimit(true))).unpinned).toEqual({ functions: 29, files: 1 });
    });

    it("keeps the cards nearest a thread's entry when the thread doesn't fit whole", async () => {
        const long = syntheticPr("feat: a long chain", [
            { path: "src/chain.ts", functions: Array.from({ length: LIMITS.cards + 8 }, (_, i) => ({ name: `link${i}`, calls: i < LIMITS.cards + 7 ? [`link${i + 1}`] : [], change: "changed" as const })) },
        ]);
        const review = await reviewOf(long);
        expect(review.pins).toHaveLength(LIMITS.cards);
        expect(review.pins.filter((p) => p.kind === "change").map((p) => p.name)).toEqual(Array.from({ length: LIMITS.cards - 1 }, (_, i) => `link${i}()`));
        expect(review.unpinned).toEqual({ functions: 9, files: 0 });
    });

    it("keeps cards that share strings when a thread has more entries than the board has room", async () => {
        const star = syntheticPr("feat: more callers of one helper than the board holds", [
            {
                path: "src/star.ts",
                functions: [
                    ...Array.from({ length: LIMITS.cards + 8 }, (_, i) => ({ name: `caller${i}`, calls: ["hub"], change: "changed" as const })),
                    { name: "hub", calls: ["leaf"], change: "changed" as const },
                    { name: "leaf", change: "changed" as const },
                ],
            },
        ]);
        const review = await reviewOf(star);
        expect(review.pins).toHaveLength(LIMITS.cards);
        expect(review.pins.map((p) => p.name)).toEqual(expect.arrayContaining(["hub()", "leaf()"]));
        expect(review.links).toHaveLength(LIMITS.cards - 2);
    });
});

describe("Python, Go and Rust", () => {
    it("name same-named cards after what holds them, joined as each language joins a member", async () => {
        const model = (name: string, n: number) => `class ${name}:\n    class Meta:\n        ordering = ${n}\n`;
        const modelPatch = (name: string, n: number) => `@@ -1,3 +1,3 @@\n class ${name}:\n     class Meta:\n-        ordering = 0\n+        ordering = ${n}`;
        const shape = (name: string, n: number) => `struct ${name};\n\nimpl ${name} {\n    fn area(&self) -> u32 {\n        ${n}\n    }\n}\n`;
        const shapePatch = (name: string, n: number) => `@@ -3,7 +3,7 @@\n impl ${name} {\n     fn area(&self) -> u32 {\n-        0\n+        ${n}\n     }\n }`;
        const review = await small(
            { "app/article.py": model("Article", 1), "app/author.py": model("Author", 2), "src/square.rs": shape("Square", 1), "src/circle.rs": shape("Circle", 2) },
            { "app/article.py": modelPatch("Article", 1), "app/author.py": modelPatch("Author", 2), "src/square.rs": shapePatch("Square", 1), "src/circle.rs": shapePatch("Circle", 2) }
        );
        expect(review.pins.filter((p) => p.kind !== "pr").map((p) => p.name).toSorted()).toEqual(["Circle::area()", "Square::area()", "class Article.Meta", "class Author.Meta"]);
    });

    it("name same-named Java methods after their class", async () => {
        const point = (name: string, n: number) => `class ${name} {\n    public String toString() {\n        return "${n}";\n    }\n}\n`;
        const patch = (name: string, n: number) => `@@ -1,5 +1,5 @@\n class ${name} {\n     public String toString() {\n-        return "0";\n+        return "${n}";\n     }\n }`;
        const review = await small({ "src/Point.java": point("Point", 1), "src/Line.java": point("Line", 2) }, { "src/Point.java": patch("Point", 1), "src/Line.java": patch("Line", 2) });
        expect(review.pins.filter((p) => p.kind !== "pr").map((p) => p.name).toSorted()).toEqual(["Line.toString()", "Point.toString()"]);
    });

    it("link through their resolver, as JavaScript and TypeScript do: calls, uses, and a test file's tests", async () => {
        const review = await small(
            {
                "app/__init__.py": "",
                "app/run.py": "from .util import helper, LIMIT\n\ndef run(x):\n    value = helper(x)\n    return LIMIT + value\n",
                "app/util.py": "LIMIT = 3\n\ndef helper(x):\n    return x + LIMIT\n",
                "tests/test_run.py": "from app.run import run\n\ndef test_run():\n    assert run(1) == 4\n",
            },
            {
                "app/run.py": "@@ -1,5 +1,5 @@\n from .util import helper, LIMIT\n \n def run(x):\n-    value = x\n+    value = helper(x)\n     return LIMIT + value",
                "app/util.py": "@@ -1,4 +1,4 @@\n-LIMIT = 2\n+LIMIT = 3\n \n def helper(x):\n-    return x\n+    return x + LIMIT",
                "tests/test_run.py": "@@ -1,3 +1,4 @@\n from app.run import run\n+\n def test_run():\n     assert run(1) == 4",
            }
        );
        const name = (id: string) => present(review.pins.find((p) => p.id === id)).name;
        expect(review.links.map((l) => `${l.kind} ${name(l.from)} → ${name(l.to)}`)).toEqual(["calls run() → helper()", "uses run() → LIMIT", "uses helper() → LIMIT", "tests test_run.py → run()"]);
        expect(present(review.pins.find((p) => p.kind === "test")).lane).toBe("under");
    });

    it("count a module the read tier found but didn't take, over READ.chars, so a module two roots hold makes no string", async () => {
        const main = "from core import thing\n\ndef run():\n    thing()\n";
        const lib = "def thing():\n    pass\n";
        const raw = new Map([
            ["app/__init__.py", ""],
            ["app/main.py", main],
            ["libs/core/__init__.py", lib],
            ["core.py", `${lib}\n${"# padding\n".repeat(41_000)}`],
        ]);
        const { pr } = honoFixture();
        const added = (path: string) => ({ path, status: "added" as const, additions: getOrThrow(raw, path).split("\n").length, deletions: 0 });
        const review = await reviewOf({ pr: { ...pr, changedFiles: 2 }, files: [added("app/main.py"), added("libs/core/__init__.py")], raw });
        expect(review.links.filter((l) => l.kind === "calls")).toEqual([]);
        // Without the long one, libs/core is the only `core`.
        raw.delete("core.py");
        const alone = await reviewOf({ pr: { ...pr, changedFiles: 2 }, files: [added("app/main.py"), added("libs/core/__init__.py")], raw });
        expect(alone.links.filter((l) => l.kind === "calls")).toHaveLength(1);
    });

    it("draw Java's constructor call to its class's card where the constructor has none", async () => {
        const review = await small(
            {
                "src/main/java/p/Base.java": "package p;\n\npublic class Base {\n    long count;\n\n    protected Base(int x) {}\n}\n",
                "src/main/java/p/Sub.java": "package p;\n\npublic class Sub extends Base {\n    Sub() {\n        super(1);\n    }\n}\n",
            },
            {
                "src/main/java/p/Base.java": "@@ -1,6 +1,6 @@\n package p;\n \n public class Base {\n-    int count;\n+    long count;\n \n     protected Base(int x) {}",
                "src/main/java/p/Sub.java": "@@ -3,5 +3,5 @@\n public class Sub extends Base {\n     Sub() {\n-        super(0);\n+        super(1);\n     }\n }",
            }
        );
        const name = (id: string) => present(review.pins.find((p) => p.id === id)).name;
        expect(review.links.map((l) => `${l.kind} ${name(l.from)} → ${name(l.to)}`)).toEqual(["calls Sub() → class Base"]);
    });

    it("draw no string in a language without a rule table: its cards come from line patterns", async () => {
        const review = await small(
            { "lib/a.rb": "class A\n  def run\n    helper(1)\n  end\n\n  def helper(x)\n    x\n  end\nend\n" },
            { "lib/a.rb": "@@ -1,9 +1,9 @@\n class A\n   def run\n-    helper(0)\n+    helper(1)\n   end\n \n   def helper(x)\n-    x + 1\n+    x\n   end\n end" }
        );
        expect(review.pins.map((p) => p.name)).toEqual(["The PR", "run()", "helper()"]);
        expect(review.links).toEqual([]);
    });

    it("rank calls above type uses when the board overflows: a call chain keeps its place among types many functions use", async () => {
        // Four types, each used by enough functions that they and the chain overflow the board.
        const users = Math.ceil(LIMITS.cards / 4) + 2;
        const types = Array.from({ length: 4 }, (_, k) => [`type T${k} struct{}`, ...Array.from({ length: users }, (_, i) => `func use${k}x${i}(t T${k}) {}`)]).flat();
        const chain = Array.from({ length: 8 }, (_, i) => (i < 7 ? `func step${i}() { step${i + 1}() }` : `func step${i}() {}`));
        const text = ["package big", "", ...types, ...chain, ""].join("\n");
        const { pr } = honoFixture();
        const review = await reviewOf({
            pr: { ...pr, changedFiles: 1 },
            files: [{ path: "big/big.go", status: "added", additions: text.split("\n").length - 1, deletions: 0 }],
            raw: new Map([["big/big.go", text]]),
        });
        expect(review.pins).toHaveLength(LIMITS.cards);
        expect(review.pins.filter((p) => p.name.startsWith("step")).map((p) => p.name)).toEqual(Array.from({ length: 8 }, (_, i) => `step${i}()`));
        expect(review.links.filter((l) => l.kind === "calls")).toHaveLength(7);
    });
});

describe("a file added whole without its patch", () => {
    it("is read anyway: every line is new, so its declarations are cards and their calls link", async () => {
        const { pr } = honoFixture();
        const text = "pub struct Request {\n    id: u32,\n}\n\nimpl Request {\n    pub fn new(id: u32) -> Self {\n        Self::check(id);\n        Self { id }\n    }\n\n    fn check(id: u32) {}\n}\n";
        const files: PrFile[] = [{ path: "src/request.rs", status: "added", additions: 12, deletions: 0 }];
        const review = await reviewOf({ pr: { ...pr, changedFiles: 1 }, files, raw: new Map([["src/request.rs", text]]) });
        expect(review.files[0]).toMatchObject({ hasPatch: true, lines: 12 });
        expect(review.files[0].hunks.flatMap((h) => h.lines).every((l) => l.t === "add")).toBe(true);
        expect(review.pins.filter((p) => p.kind === "change").map((p) => `${p.name} ${p.status}`)).toEqual(expect.arrayContaining(["Request::new() new", "Request::check() new"]));
        const name = (id: string) => present(review.pins.find((p) => p.id === id)).name;
        expect(review.links.map((l) => `${l.kind} ${name(l.from)} → ${name(l.to)}`)).toEqual(["calls Request::new() → Request::check()"]);
    });
});

describe("the two Vite cases", () => {
    it("gives a line deleted right before a declaration to that declaration: no file card repeats it", async () => {
        const review = await small(
            { "src/asset.ts": "export const a = 2\n\n/** Doc. */\nexport function render(x: number) {\n  return x\n}\n" },
            { "src/asset.ts": "@@ -1,7 +1,6 @@\n-export const a = 1\n+export const a = 2\n \n-// old note\n /** Doc. */\n export function render(x: number) {\n-  return x + 1\n+  return x\n }" }
        );
        expect(review.pins.map((p) => p.name)).toEqual(["The PR", "a", "render()"]);
        expect(review.pins.find((p) => p.name === "render()")).toMatchObject({ from: 3, del: 2, add: 1 });
    });

    it("names a change inside a multi-line import after the file's imports, with an imports string", async () => {
        const review = await small(
            {
                "src/css.ts": 'import {\n  first,\n  second,\n} from "./asset"\n\nexport function css() {\n  return first() + second()\n}\n',
                "src/asset.ts": "export function first() {\n  return 1\n}\n\nexport function second() {\n  return 2\n}\n",
            },
            {
                "src/css.ts": '@@ -1,8 +1,8 @@\n import {\n   first,\n-  third,\n+  second,\n } from "./asset"\n \n export function css() {\n-  return first() + third()\n+  return first() + second()',
                "src/asset.ts": "@@ -1,7 +1,7 @@\n export function first() {\n-  return 0\n+  return 1\n }\n \n export function second() {\n-  return 3\n+  return 2\n }",
            }
        );
        expect(present(review.pins.find((p) => p.kind === "file")).name).toBe("css.ts imports");
        expect(review.links.filter((l) => l.from === "file:src/css.ts").map((l) => `${l.kind} → ${l.to}`)).toEqual(["imports → src/asset.ts:5"]);
    });

    it("names cards that share a name after what holds them, and leaves a name no other card has as it is", async () => {
        const story = (name: string, n: number) => `export const ${name} = {\n  args: { size: "small" },\n  play: async () => {\n    await check(${n})\n  },\n}\n`;
        const patch = (name: string, n: number) => `@@ -1,6 +1,6 @@\n export const ${name} = {\n   args: { size: "small" },\n   play: async () => {\n-    await check(0)\n+    await check(${n})\n   },\n }`;
        const review = await small(
            { "src/button.stories.tsx": story("Primary", 1), "src/card.stories.tsx": story("Loading", 2), "src/check.ts": "export function check(n: number) {\n  return n + 1\n}\n" },
            {
                "src/button.stories.tsx": patch("Primary", 1),
                "src/card.stories.tsx": patch("Loading", 2),
                "src/check.ts": "@@ -1,3 +1,3 @@\n export function check(n: number) {\n-  return n\n+  return n + 1\n }",
            }
        );
        expect(review.pins.filter((p) => p.kind !== "pr").map((p) => p.name).toSorted()).toEqual(["Loading.play()", "Primary.play()", "check()"]);
    });
});
