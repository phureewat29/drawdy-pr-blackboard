import { describe, expect, it } from "@jest/globals";
import { index, links, targets, units } from "../../../test/rules.ts";

describe("Go's units", () => {
    it("name a method with its receiver's type, and run a function past a label at column 0", async () => {
        const f = await index("srv/s.go", "package srv\n\n// S serves.\ntype S struct{}\n\nfunc (s *S) Start() {\nloop:\n\tfor {\n\t\tbreak loop\n\t}\n}\n\nfunc (s *List[T]) Len() int { return 0 }\n\nfunc New() *S { return &S{} }\n");
        expect(units(f)).toEqual(["type S 3-4", "S.Start() 6-11", "List.Len() 13-13", "New() 15-15"]);
    });
});

describe("Go's links", () => {
    it("sees a package's other files, and another package through go.mod's module path", async () => {
        const found = await links({
            "go.mod": "module example.com/m\n",
            "srv/a.go": "package srv\n\nfunc A() { B() }\n",
            "srv/b.go": "package srv\n\nfunc B() {}\n",
            "cmd/main.go": 'package main\n\nimport "example.com/m/srv"\n\nfunc main() { srv.A() }\n',
        });
        expect(found).toEqual(["srv/a.go:3 call B()", "cmd/main.go:5 call A()"]);
    });

    it("lets only tests see a `_test.go` file's names", async () => {
        const found = await links({
            "srv/a.go": "package srv\n\nfunc A() { helper() }\n",
            "srv/a_test.go": "package srv\n\nfunc helper() {}\n\nfunc TestA(t *testing.T) { A(); helper() }\n",
        });
        expect(found).toEqual(["srv/a_test.go:5 call A()", "srv/a_test.go:5 call helper()"]);
    });

    it("reaches a method through its receiver's type, never through an interface or a field holding a function", async () => {
        const found = await links({
            "s.go": "package s\n\ntype S struct{ Run func() }\n\nfunc (s *S) A() {\n\ts.B()\n\ts.Run()\n}\n\nfunc (s *S) B() {}\n\ntype T struct{}\n\nfunc (t T) Run() {}\n\ntype I interface{ B() }\n\nfunc use(i I) { i.B() }\n",
        });
        expect(found.filter((l) => l.includes(" call "))).toEqual(["s.go:6 call S.B()"]);
    });

    it("takes no method from an embedded type: the struct's own, in a file of the package not read, would win", async () => {
        const found = await links({ "s.go": "package s\n\ntype E struct{}\n\nfunc (e *E) M() {}\n\ntype S struct{ E }\n\nfunc use(s *S) { s.M() }\n" });
        expect(found.filter((l) => l.includes(" call "))).toEqual([]);
    });

    it("draws no string from a method to its own type, but does from a function", async () => {
        const found = await links({ "s.go": "package s\n\ntype S struct{}\n\nfunc (s *S) Copy() S { return S{} }\n\nfunc New() *S { return &S{} }\n" });
        expect(found).toEqual(["s.go:7 type type S", "s.go:7 type type S"]);
    });

    it("sees a local only after its statement: above `x :=`, and in its own value, the name is the one outside", async () => {
        const found = await links({
            "a.go": "package a\n\ntype Config struct{}\n\nfunc (c *Config) Load() *Other { return nil }\n\ntype Other struct{}\n\nfunc (o *Other) Load() {}\n\nfunc f(cfg *Config) {\n\tif true {\n\t\tcfg.Load()\n\t\tcfg := cfg.Load()\n\t\tcfg.Load()\n\t}\n}\n",
        });
        expect(found.filter((l) => l.includes(" call "))).toEqual(["a.go:13 call Config.Load()", "a.go:14 call Config.Load()", "a.go:15 call Other.Load()"]);
    });

    it("binds a method's receiver type parameters and a generic type's own, so a same-named type gets no link", async () => {
        const found = await links({
            "p/a.go": "package p\n\ntype T struct{}\n\nfunc (T) Close() {}\n\ntype List[T any] struct {\n\titems []T\n}\n\nfunc (l *List[T]) Each(v T) {\n\tv.Close()\n}\n\ntype Node[T any] struct {\n\tval T\n}\n\nfunc Drain(n *Node[int]) {\n\tn.val.Close()\n}\n",
        });
        expect(found).toEqual(["p/a.go:19 type type Node"]);
    });

    it("links nothing into a file another build holds: a GOOS or GOARCH suffix, or a `//go:build` line, the source's build doesn't imply; of twins, the one the source's build holds", async () => {
        const found = await targets({
            "tui/light.go": "package tui\n\nfunc Read() {\n\tgetch()\n}\n",
            "tui/light_windows.go": "package tui\n\nfunc getch() int {\n\treturn 0\n}\n",
            "tui/light_linux.go": "package tui\n\nfunc getch() int {\n\treturn 1\n}\n",
            "tui/run_linux.go": "package tui\n\nfunc run() {\n\tgetch()\n}\n",
            "p/conn.go": "package p\n\ntype Conn struct{}\n\nfunc (c *Conn) Read() {\n\tc.poll()\n}\n",
            "p/conn_linux.go": "package p\n\nfunc (c *Conn) poll() {}\n",
            "p/conn_linux_test.go": "package p\n\nfunc TestPoll(t *testing.T) {\n\tvar c Conn\n\tc.poll()\n}\n",
            "q/a.go": "//go:build linux && amd64\n\npackage q\n\nfunc A() {\n\tb()\n}\n",
            "q/b.go": "//go:build linux\n\npackage q\n\nfunc b() {}\n",
        });
        expect(found.filter((l) => l.includes(" call "))).toEqual(["tui/run_linux.go:4 call tui/light_linux.go:3", "p/conn_linux_test.go:5 call p/conn_linux.go:3", "q/a.go:6 call q/b.go:5"]);
    });

    it("takes an imported folder's package as its files declare it: never a `package main` or `//go:build ignore` file, and named by its package clause", async () => {
        const found = await links({
            "go.mod": "module example.com/m\n",
            "cmd/run.go": 'package main\n\nimport "example.com/m/lib"\n\nfunc main() {\n\tlib.Generate()\n}\n',
            "lib/gen.go": "//go:build ignore\n\npackage main\n\nfunc Generate() {}\n",
            "internal/version/info.go": "package buildinfo\n\nfunc Print() {}\n",
            "app/a.go": 'package app\n\nimport "example.com/m/internal/version"\n\nfunc run() {\n\tbuildinfo.Print()\n\tversion.Print()\n}\n',
            "tools/go.mod": "module example.com/m/tools\n",
            "tools/gen/gen.go": "package gen\n\nfunc Run() {}\n",
            "app/b.go": 'package app\n\nimport "example.com/m/tools/gen"\n\nfunc other() {\n\tgen.Run()\n}\n',
        });
        expect(found.filter((l) => l.includes(" call "))).toEqual(["app/a.go:6 call Print()"]);
    });

    it("reads a parameter's name as no use, in a function type or an interface's method too (syncthing#10472's `func(folder string)`)", async () => {
        const found = await links({
            "a.go": "package a\n\ntype folder struct{}\n\nfunc use() {\n\tmethods := []func(folder string) error{}\n\t_ = methods\n}\n\ntype Handler func(folder string, rest ...folder) error\n\ntype Model interface {\n\tScan(folder string) error\n}\n",
        });
        expect(found).toEqual(["a.go:10 type type folder"]);
    });

    it("keeps no build answer from one review for the next in the same worker", async () => {
        const target = "//go:build linux\n\npackage term\n\nfunc getch() {}\n";
        const first = await targets({ "go.mod": "module example.com/m\n", "term/a.go": "//go:build linux\n\npackage term\n\nfunc Read() {\n\tgetch()\n}\n", "term/f.go": target });
        expect(first).toEqual(["term/a.go:6 call term/f.go:5"]);
        const second = await targets({ "go.mod": "module example.com/m\n", "term/a.go": "package term\n\nfunc Read() {\n\tgetch()\n}\n", "term/f.go": target });
        expect(second).toEqual([]);
    });

    it("reads a build constraint as go/build does, the file name cut at its first dot", async () => {
        const fn = (pkg: string, header = "") => `${header}package ${pkg}\n\nfunc f() {}\n`;
        const call = (pkg: string, header = "") => `${header}package ${pkg}\n\nfunc Caller() {\n\tf()\n}\n`;
        const cases: [string, string, string, string, boolean][] = [
            ["a.go", call("p"), "f_linux.go", fn("p"), false],
            ["a_linux.go", call("p"), "f_linux.go", fn("p"), true],
            ["a_android.go", call("p"), "f_linux.go", fn("p"), true],
            ["a_linux.go", call("p"), "f_android.go", fn("p"), false],
            ["a.go", call("p", "//go:build linux || darwin\n\n"), "f.go", fn("p", "//go:build unix\n\n"), true],
            ["a.go", call("p", "//go:build !windows\n\n"), "f.go", fn("p", "//go:build unix\n\n"), false],
            ["a.go", call("p"), "f.go", fn("p", "//go:build integration\n\n"), false],
            ["a.go", call("p", "//go:build integration\n\n"), "f.go", fn("p", "//go:build integration\n\n"), true],
            ["a.go", call("p", "//go:build integration && linux\n\n"), "f_linux.go", fn("p"), true],
            ["a_linux_test.go", call("p"), "f_linux.go", fn("p"), true],
            ["a_test.go", call("p"), "f_linux.go", fn("p"), false],
            ["a.go", call("p"), "linux.go", fn("p"), true],
            ["linux_test.go", call("p"), "f_linux.go", fn("p"), false],
            ["a.go", call("p", "// +build linux,amd64\n\n"), "f_linux.go", fn("p"), true],
            ["a.go", call("p", "// +build linux darwin\n\n"), "f_linux.go", fn("p"), false],
            ["a.go", call("p"), "f.go", fn("p", "//go:build go1.21\n\n"), true],
            ["a.go", call("p"), "f.go", fn("p", "//go:build !go1.21\n\n"), false],
            ["a.go", call("p"), "gen.go", fn("p", "//go:build ignore\n\n"), false],
            ["a.go", call("p"), "f.go", fn("p", "//go:build linux &&\n\n"), false],
            ["a.go", call("p"), "types_linux.pb.go", fn("p"), false],
            ["a_linux.go", call("p"), "types_linux.pb.go", fn("p"), true],
            ["a_linux_amd64.go", call("p"), "f_linux.go", fn("p"), true],
            ["a_linux.go", call("p"), "f_linux_amd64.go", fn("p"), false],
            ["a_amd64.go", call("p"), "f_amd64.go", fn("p"), true],
            ["a.go", call("p", "//go:build (linux && amd64) || (linux && arm64)\n\n"), "f_linux.go", fn("p"), true],
            ["a.go", call("p"), "f.go", "package p\n\n//go:build linux\n\nfunc f() {}\n", true],
        ];
        const got: string[] = [];
        for (const [k, [from, fromText, to, toText, link]] of cases.entries()) {
            const found = await targets({ "go.mod": "module example.com/m\n", [`p${k}/${from}`]: fromText.replace("package p", `package p${k}`), [`p${k}/${to}`]: toText.replace("package p", `package p${k}`) });
            if (found.some((l) => l.includes(" call ")) !== link) got.push(`${from} -> ${to}: ${link ? "no link" : "a link"}`);
        }
        expect(got).toEqual([]);
    });

    it("calls a conversion `T(v)` a use of the type", async () => {
        const found = await links({ "p/a.go": "package p\n\ntype Mode int\n\nfunc set(v int) Mode {\n\treturn Mode(v)\n}\n" });
        expect(found).toEqual(["p/a.go:5 type type Mode", "p/a.go:6 type type Mode"]);
    });
});
