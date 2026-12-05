import { describe, expect, it } from "@jest/globals";
import { index, links, targets, units } from "../../../test/rules.ts";

describe("Python's units", () => {
    it("are classes, functions, methods named with their class, and module-level values; `def new` and `def delete` too", async () => {
        const f = await index("app/store.py", "LIMIT = 3\n\n# A store.\nclass Store:\n    def new(self):\n        def inner():\n            pass\n\n    def delete(self, key):\n        pass\n\ndef delete(key):\n    pass\n");
        expect(units(f)).toEqual(["LIMIT 1-1", "class Store 3-10", "Store.new() 5-7", "Store.delete() 9-10", "delete() 12-13"]);
    });

    it("take a `type X = ...` alias as a type, though tags.scm predates it", async () => {
        const f = await index("app/types.py", "type Pair = tuple[int, int]\n\ndef first(p: Pair) -> int:\n    return p[0]\n");
        expect(units(f)).toEqual(["type Pair 1-1", "first() 3-4"]);
    });

    it("join `@overload` signatures to their implementation, and a property's setter and deleter to its getter, as one card", async () => {
        const f = await index(
            "app/a.py",
            "class A:\n    @overload\n    def get(self, k: int) -> int: ...\n    @overload\n    def get(self, k: str) -> str: ...\n    def get(self, k):\n        return k\n\n    @property\n    def size(self):\n        return 1\n\n    @size.setter\n    def size(self, v):\n        pass\n\n    def other(self):\n        pass\n"
        );
        expect(units(f)).toEqual(["class A 1-18", "A.get() 2-7", "A.size 9-15", "A.other() 17-18"]);
    });

    it("name a property without `()`: it reads as a value", async () => {
        const f = await index(
            "app/dep.py",
            "import functools\nfrom functools import cached_property\n\nclass Dependant:\n    @property\n    def name(self):\n        return 1\n\n    @cached_property\n    def is_gen_callable(self):\n        return 2\n\n    @functools.cached_property\n    def path(self):\n        return 3\n\n    @staticmethod\n    def make():\n        return 4\n"
        );
        expect(units(f).slice(1)).toEqual(["Dependant.name 5-7", "Dependant.is_gen_callable 9-11", "Dependant.path 13-15", "Dependant.make() 17-19"]);
    });

    it("read names in f-strings, never in docstrings, comments or strings", async () => {
        const f = await index("a.py", 'def run():\n    """Calls helper() first."""\n    # helper()\n    s = "helper()"\n    return f"{helper()}"\n');
        expect(f.sites.filter((s) => s.name === "helper").map((s) => `${s.line} ${s.ref}`)).toEqual(["5 call"]);
    });
});

describe("Python's links", () => {
    it("follows imports: names, aliases, relative modules and `import a.b`", async () => {
        const found = await links({
            "app/__init__.py": "",
            "app/util.py": "def helper():\n    pass\n\nclass Box:\n    def size(self):\n        return 1\n",
            "app/run.py": "from .util import helper as h, Box\nimport app.util\n\ndef run():\n    h()\n    app.util.helper()\n    return Box().size()\n",
        });
        expect(found.filter((l) => l.startsWith("app/run.py"))).toEqual([
            "app/run.py:5 call helper()",
            "app/run.py:6 call helper()",
            "app/run.py:7 call class Box",
            "app/run.py:7 call Box.size()",
            "app/run.py:1 import helper()",
            "app/run.py:1 import class Box",
        ]);
    });

    it("leaves a name a local, a parameter or a builtin binds", async () => {
        const found = await links({ "a.py": "def helper():\n    pass\n\ndef run(helper):\n    helper()\n\ndef go():\n    helper = 1\n    helper()\n    print(len([]))\n" });
        expect(found).toEqual([]);
    });

    it("reads a method through the class's bases in C3 order, and `super()` from the next class on", async () => {
        const found = await links({
            "a.py": "class A:\n    def m(self):\n        pass\n\nclass B(A):\n    def m(self):\n        super().m()\n\nclass C(A):\n    pass\n\nclass D(B, C):\n    def run(self):\n        self.m()\n",
        });
        expect(found).toEqual(expect.arrayContaining(["a.py:7 call A.m()", "a.py:14 call B.m()"]));
        expect(found).not.toContain("a.py:14 call A.m()");
    });

    it("is sure of the class's first base when another base wasn't read: C3 puts it right after the class", async () => {
        const found = await links({ "a.py": "from typing import Generic\n\nclass A:\n    def m(self):\n        pass\n\nclass B(A, Generic[T]):\n    def run(self):\n        self.m()\n        super().m()\n" });
        expect(found).toEqual(["a.py:7 value class A", "a.py:9 call A.m()", "a.py:10 call A.m()"]);
    });

    it("is sure only of a class's own body when a base wasn't read", async () => {
        const found = await links({ "a.py": "from pkg import Base\n\nclass C(Base):\n    def own(self):\n        pass\n\n    def run(self):\n        self.own()\n        self.inherited()\n" });
        expect(found).toEqual(["a.py:8 call C.own()"]);
    });

    it("keeps a class's order cut short by the depth limit only for the ask that cut it: a class nearer the base links whichever is asked first", async () => {
        const chain = Array.from({ length: 45 }, (_, i) => (i === 44 ? "class C44:\n    def m(self):\n        pass\n" : `class C${i}(C${i + 1}):\n    pass\n`)).join("\n");
        const calls = async (...lines: string[]) => (await links({ "a.py": `${chain}\n${lines.join("\n")}\n` })).filter((l) => l.endsWith(".m()"));
        expect(await calls("C10().m()")).toEqual(["a.py:137 call C44.m()"]);
        // C0's chain is past the limit: asked first, it cuts C10's order short inside it, and C10 asked itself still reads its whole order.
        expect(await calls("C0().m()", "C10().m()")).toEqual(["a.py:138 call C44.m()"]);
        expect(await calls("C10().m()", "C0().m()")).toEqual(["a.py:137 call C44.m()"]);
    });

    it("follows an inheritance cycle to the depth limit, and links its methods the same whichever class is asked first", async () => {
        const cycle = "class A(B):\n    x = 1\n\nclass B(A):\n    def m(self):\n        pass\n";
        const calls = async (...lines: string[]) => (await links({ "a.py": `${cycle}\n${lines.join("\n")}\n` })).filter((l) => l.endsWith(".m()"));
        expect(await calls("A().m()", "B().m()")).toEqual(["a.py:8 call B.m()", "a.py:9 call B.m()"]);
        expect(await calls("B().m()", "A().m()")).toEqual(["a.py:8 call B.m()", "a.py:9 call B.m()"]);
    });

    it("leaves a method an attribute set on self hides, or a class attribute of the same name", async () => {
        const found = await links({
            "a.py": "class A:\n    def __init__(self):\n        self.handler = None\n\n    def handler(self):\n        pass\n\n    def m(self):\n        self.handler()\n\nclass B(A):\n    m = None\n\n    def run(self):\n        self.m()\n",
        });
        expect(found).toEqual(["a.py:11 value class A"]);
    });

    // tree-sitter-python ends a class at its body: a stray token after it lands outside the class, so the body holds every field.
    it("reads a class's fields from its body, a stray token after the class too", async () => {
        const code = "class Helper:\n    def run(self):\n        pass\n\nclass A:\n    def __init__(self):\n        self.h = Helper()\n\n    def go(self):\n        self.h.run()\n";
        expect(await targets({ "a.py": code })).toEqual(["a.py:7 call a.py:1", "a.py:10 call a.py:2"]);
        expect(await targets({ "a.py": `${code}    )\n` })).toEqual(["a.py:7 call a.py:1", "a.py:10 call a.py:2"]);
    });

    it("reads a whole string annotation as the type it names, never a Literal's string", async () => {
        const found = await links({ "a.py": 'class Box:\n    def size(self):\n        return 1\n\ndef box():\n    pass\n\ndef run(b: "Box", kind: Literal["box"]) -> "Box":\n    return b.size()\n' });
        expect(found).toEqual(["a.py:8 type class Box", "a.py:8 type class Box", "a.py:9 call Box.size()"]);
    });

    it("reads a class body in order: above a definition in it, and in its bases, the name is the one outside", async () => {
        const found = await links({ "a.py": "def helper():\n    return 1\n\nclass Base:\n    pass\n\nclass A(Base):\n    Base = 2\n    x = helper()\n\n    def helper(self):\n        return 2\n\n    y = helper(None)\n" });
        expect(found).toEqual(["a.py:7 value class Base", "a.py:9 call helper()", "a.py:14 call A.helper()"]);
    });

    it("reads a default value where the function is defined", async () => {
        const found = await links({ "a.py": "LIMIT = 3\n\ndef run(x, LIMIT=LIMIT):\n    return LIMIT\n" });
        expect(found).toEqual(["a.py:3 value LIMIT"]);
    });

    it("links a joined `@overload` group or property as one card", async () => {
        const found = await links({ "a.py": "class A:\n    @property\n    def size(self):\n        return 1\n\n    @size.setter\n    def size(self, v):\n        pass\n\n    def run(self):\n        return self.size\n" });
        expect(found).toEqual(["a.py:6 value A.size", "a.py:11 value A.size"]);
    });

    it("takes `self` and `super()` in a class inside a function as that class's, which has no card", async () => {
        const found = await links({
            "a.py": "class Base:\n    def __init__(self):\n        pass\n\nclass Outer(Base):\n    def close(self):\n        pass\n\n    def make(self):\n        def factory():\n            class Conn(Base):\n                def close(self):\n                    pass\n\n                def stop(self):\n                    self.close()\n                    super().__init__()\n            return Conn\n        return factory\n",
        });
        expect(found.filter((l) => l.includes(" call "))).toEqual([]);
    });

    it("reads a class body's annotation where it is written: a nested class shadows a module-level one", async () => {
        const found = await targets({ "a.py": "class Mode:\n    def describe(self):\n        pass\n\nclass Config:\n    class Mode:\n        def describe(self):\n            pass\n\n    mode: Mode\n\n    def show(self):\n        self.mode.describe()\n" });
        expect(found.filter((l) => l.includes(" call "))).toEqual(["a.py:13 call a.py:7"]);
    });

    it("binds PEP 695 type parameters, which annotations see, so a module-level class of the same name gets no link", async () => {
        const found = await links({ "a.py": "class T:\n    def m(self):\n        pass\n\ndef first[T](items: list[T]) -> T:\n    return items[0]\n\nclass Box[T]:\n    def get(self) -> T:\n        pass\n" });
        expect(found).toEqual([]);
    });

    it("knows no type for a local that a nested function rebinds through `nonlocal`", async () => {
        const found = await links({ "a.py": "class A:\n    def m(self):\n        pass\n\nclass B:\n    def m(self):\n        pass\n\ndef outer():\n    x = A()\n    def swap():\n        nonlocal x\n        x = B()\n    swap()\n    x.m()\n" });
        expect(found.filter((l) => l.includes(" call "))).toEqual(["a.py:10 call class A", "a.py:13 call class B"]);
    });

    it("knows no type for a module's name a function rebinds through `global`; a local of that name keeps its own", async () => {
        const found = await links({
            "a.py": "class A:\n    def m(self):\n        pass\n\nclass B:\n    def m(self):\n        pass\n\nx = A()\n\ndef swap():\n    global x\n    x = B()\n\ndef use():\n    x.m()\n\ndef outer():\n    x = A()\n    def reset():\n        global x\n        x = B()\n    reset()\n    x.m()\n",
        });
        expect(found.filter((l) => l.includes(".m()"))).toEqual(["a.py:24 call A.m()"]);
    });

    it("takes from `from m import *` a literal `__all__`'s names, or else the public ones; any other `__all__` proves nothing", async () => {
        const found = await links({
            "pkg/__init__.py": "",
            "pkg/m.py": '__all__ = ["a"]\n\ndef a():\n    pass\n\ndef helper():\n    pass\n',
            "pkg/n.py": "def _private():\n    pass\n\ndef public():\n    pass\n",
            "pkg/o.py": '__all__ = ["b"] + extra\n\ndef b():\n    pass\n',
            "pkg/run.py": "from pkg.m import *\nfrom pkg.n import *\n\ndef go():\n    helper()\n    a()\n    _private()\n    public()\n",
            "pkg/run2.py": "from pkg.o import *\n\ndef go():\n    b()\n",
        });
        expect(found.filter((l) => l.startsWith("pkg/run"))).toEqual(["pkg/run.py:6 call a()", "pkg/run.py:8 call public()"]);
    });

    it("reads no write to an attribute as a use of it: `a.run = ...`, `del a.run`", async () => {
        const found = await links({ "a.py": "class A:\n    def run(self):\n        pass\n\ndef patch(a: A):\n    a.run = None\n    del a.run\n    a.run()\n" });
        expect(found).toEqual(["a.py:5 type class A", "a.py:8 call A.run()"]);
    });

    it("finds an absolute import only under the roots Python searches: no standard-library name, no folder elsewhere, no module two roots hold", async () => {
        const found = await links({
            "app/__init__.py": "",
            "app/json.py": "def dumps(obj):\n    return obj\n",
            "app/logging.py": "def getLogger(name):\n    pass\n",
            "app/api.py": "import json\nfrom logging import getLogger\n\ndef render(data):\n    return json.dumps(data)\n\ndef log():\n    getLogger(__name__)\n",
            "app/view.py": "from app.json import dumps\n\ndef show(x):\n    return dumps(x)\n",
            "homeassistant/__init__.py": "",
            "homeassistant/components/__init__.py": "",
            "homeassistant/components/wled/__init__.py": "",
            "homeassistant/components/wled/coordinator.py": "class Coordinator:\n    def refresh(self):\n        pass\n",
            "homeassistant/components/wled/light.py": "from wled import Coordinator\n\ndef setup(c: Coordinator):\n    c.refresh()\n",
            "scripts/run.py": "import helpers\n\ndef main():\n    helpers.go()\n",
            "scripts/helpers.py": "from shared import *\n",
            "tools/helpers.py": "def go():\n    pass\n",
            "utils.py": "def load():\n    pass\n",
            "tests/utils.py": "def load():\n    pass\n",
            "tests/test_a.py": "from utils import load\n\ndef test_a():\n    load()\n",
        });
        expect(found.filter((l) => /^(app|homeassistant|scripts|tests)\//.test(l))).toEqual(["app/view.py:4 call dumps()", "app/view.py:1 import dumps()"]);
    });

    it("decides a module is unique from every path the reads found, a file too long to take among them, and names nothing where a root was never asked about", async () => {
        const files = {
            "app/__init__.py": "",
            "app/main.py": "from core import thing\n\ndef run():\n    thing()\n",
            "libs/core/__init__.py": "def thing():\n    pass\n",
        };
        // The read tier reads package markers up to the first missing one: libs/__init__.py is a 404.
        const asked = (answers: Record<string, boolean>) => {
            const found: Record<string, boolean> = { ...answers, "libs/__init__.py": false };
            return (path: string): boolean | undefined => path in files || found[path];
        };
        // core.py at the top is there, over READ.chars: two roots hold `core`.
        expect(await links(files, { exists: asked({ "core.py": true }) })).toEqual([]);
        // Neither `core.py` nor `core/__init__.py` is: libs/core is the one.
        expect(await links(files, { exists: asked({ "core.py": false, "core/__init__.py": false }) })).toEqual(["app/main.py:4 call thing()", "app/main.py:1 import thing()"]);
        // Never asked: the top might hold it.
        expect(await links(files, { exists: asked({}) })).toEqual([]);
    });

    it("searches Python's own roots only: a Rust crate's `src/` beside it is none, so a module there never asked about leaves nothing unsure", async () => {
        const files = {
            "python/pkg/__init__.py": "",
            "python/pkg/a.py": "from pkg.b import helper\n\ndef run():\n    helper()\n",
            "python/pkg/b.py": "def helper():\n    pass\n",
            "src/lib.rs": "pub fn helper() {}\n",
        };
        // Every other path was asked and is a 404; under src/ the reads stopped.
        const exists = (path: string): boolean | undefined => path in files || (path.startsWith("src/") ? undefined : false);
        expect((await links(files, { exists })).filter((l) => l.startsWith("python/"))).toEqual(["python/pkg/a.py:4 call helper()", "python/pkg/a.py:1 import helper()"]);
    });

    it("links no absolute import that runs after its file changes `sys.path`", async () => {
        const found = await links({
            "tools/run.py": 'import os\nimport sys\nsys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "lib"))\nimport helpers\n\ndef main():\n    helpers.go()\n',
            "tools/again.py": "import sys\nsys.path += ['lib']\nfrom helpers import go\n\ndef main():\n    go()\n",
            "tools/plain.py": "import sys\nprint(sys.path[0])\nimport helpers\n\ndef main():\n    helpers.go()\n",
            "lib/helpers.py": "def go():\n    pass\n",
            "helpers.py": "def go():\n    pass\n",
        });
        expect(found.filter((l) => l.startsWith("tools/"))).toEqual(["tools/plain.py:6 call go()"]);
    });

    it("links the module-level imports above a file's first `sys.path` change as usual: they run before it (transformers#44943's test)", async () => {
        const found = await links({
            "app/__init__.py": "",
            "app/config.py": "def load():\n    pass\n",
            "custom.py": "class Custom:\n    pass\n",
            "tests/test_config.py": "import sys\nfrom pathlib import Path\n\nfrom app.config import load\n\nsys.path.append(str(Path(__file__).parent / 'utils'))\nfrom custom import Custom\n\ndef test_load():\n    load()\n    Custom()\n",
        });
        expect(found.filter((l) => l.startsWith("tests/") && l.includes(" call "))).toEqual(["tests/test_config.py:10 call load()"]);
    });

    it("links the imports above a change inside a function, never one inside a function, whose run order is unknown (mypy's build.py)", async () => {
        const found = await links({
            "mypy/__init__.py": "",
            "mypy/graph_utils.py": "def topsort(x):\n    pass\n",
            "plugin.py": "def go():\n    pass\n",
            "mypy/build.py": "import sys\n\nfrom mypy.graph_utils import topsort\n\ndef load_plugins(plugin_dir):\n    sys.path.insert(0, plugin_dir)\n    import plugin\n    plugin.go()\n\ndef order(x):\n    return topsort(x)\n",
        });
        expect(found.filter((l) => l.includes(" call "))).toEqual(["mypy/build.py:11 call topsort()"]);
    });

    it("links no module-level import below the first change, though a function holds it and is called above the import", async () => {
        const found = await links({
            "app/__init__.py": "",
            "app/early.py": "def first():\n    pass\n",
            "late.py": "def second():\n    pass\n",
            "run.py": "import sys\nfrom app.early import first\n\ndef setup():\n    sys.path.insert(0, 'vendor')\n\nsetup()\nfrom late import second\n\ndef main():\n    first()\n    second()\n",
        });
        expect(found.filter((l) => l.includes(" call ") && !l.includes("setup"))).toEqual(["run.py:11 call first()"]);
    });

    it("counts a `sys.path` change under any name: `import sys as _sys`, `from sys import path`, a name the list is assigned to", async () => {
        const root = { "lib/helpers.py": "def go():\n    pass\n", "helpers.py": "def go():\n    pass\n" };
        const calls = async (body: string) => (await links({ ...root, "tools/run.py": body })).filter((l) => l.startsWith("tools/") && l.includes(" call "));
        expect(await calls("import sys as _sys\n_sys.path.insert(0, 'lib')\nimport helpers\n\ndef main():\n    helpers.go()\n")).toEqual([]);
        expect(await calls("from sys import path\npath.insert(0, 'lib')\nimport helpers\n\ndef main():\n    helpers.go()\n")).toEqual([]);
        expect(await calls("import sys\nsearch = sys.path\nsearch.insert(0, 'lib')\nimport helpers\n\ndef main():\n    helpers.go()\n")).toEqual([]);
        // Class bodies count as module level, by position.
        expect(await calls("import sys\n\nclass Tool:\n    import helpers\n    sys.path.insert(0, 'lib')\n\n    def main(self):\n        self.helpers.go()\n\nimport helpers as later\n\ndef run():\n    later.go()\n")).toEqual([]);
        // Only reading it, or naming it in a string, changes nothing.
        expect(await calls("import sys as _sys\nprint(_sys.path[0])\nnote = 'sys.path.insert(0, lib)'\nimport helpers\n\ndef main():\n    helpers.go()\n")).toEqual(["tools/run.py:7 call go()"]);
    });

    it("finds `sys`, `site` and the path list among the imports the rule table reads: aliased, and never a relative module named sys", async () => {
        const root = { "helpers.py": "def go():\n    pass\n" };
        const calls = async (body: string) => (await links({ ...root, "tools/run.py": body })).filter((l) => l.startsWith("tools/") && l.includes(" call "));
        expect(await calls("from sys import path as search\nsearch.insert(0, 'lib')\nimport helpers\n\ndef main():\n    helpers.go()\n")).toEqual([]);
        expect(await calls("import site as s\ns.addsitedir('lib')\nimport helpers\n\ndef main():\n    helpers.go()\n")).toEqual([]);
        expect(await calls("from os import sys\nsys.path.append('lib')\nimport helpers\n\ndef main():\n    helpers.go()\n")).toEqual([]);
        // `from .sys import path` is a package's own module: its `path` is no search path.
        expect(await calls("from .sys import path\npath.insert(0, 'lib')\nimport helpers\n\ndef main():\n    helpers.go()\n")).toEqual(["tools/run.py:6 call go()"]);
    });

    it("counts any change to `sys.path`: through `os.sys.path` or any chain ending in `.sys`, any method on it, the list handed to any call", async () => {
        const root = { "lib/helpers.py": "def go():\n    pass\n", "helpers.py": "def go():\n    pass\n" };
        const calls = async (body: string) => (await links({ ...root, "tools/run.py": body })).filter((l) => l.startsWith("tools/") && l.includes(" call go()"));
        expect(await calls("import os\nos.sys.path.insert(0, 'lib')\nimport helpers\n\ndef main():\n    helpers.go()\n")).toEqual([]);
        expect(await calls("import sys\n\ndef prepend(paths, where):\n    paths.insert(0, where)\n\nprepend(sys.path, 'lib')\nimport helpers\n\ndef main():\n    helpers.go()\n")).toEqual([]);
        expect(await calls("import sys\nsetup(paths=sys.path)\nimport helpers\n\ndef main():\n    helpers.go()\n")).toEqual([]);
        expect(await calls("from sys import *\np = path\nq = p\nq.insert(0, 'lib')\nimport helpers\n\ndef main():\n    helpers.go()\n")).toEqual([]);
        expect(await calls("from os import sys as s\ns.path[:0] = ['lib']\nimport helpers\n\ndef main():\n    helpers.go()\n")).toEqual([]);
        // A copy handed on, or one item read, leaves the list as it is.
        expect(await calls("import sys\nshow(sys.path[:])\nprint(sys.path[0])\nimport helpers\n\ndef main():\n    helpers.go()\n")).toEqual(["tools/run.py:7 call go()"]);
        // A builtin that only reads the list changes nothing, unless the file gives its name another meaning.
        expect(await calls("import sys\nprint(sys.path)\nn = len(sys.path)\nimport helpers\n\ndef main():\n    helpers.go()\n")).toEqual(["tools/run.py:7 call go()"]);
        expect(await calls("import sys\nfrom tools.log import print\nprint(sys.path)\nimport helpers\n\ndef main():\n    helpers.go()\n")).toEqual([]);
        expect(await calls("import sys\n\ndef list(x):\n    x.insert(0, 'lib')\n\nlist(sys.path)\nimport helpers\n\ndef main():\n    helpers.go()\n")).toEqual([]);
        // A star import, or a write through globals(), may make the name mean something else: the list handed to it counts again.
        expect(await calls("import sys\nfrom tools.log import *\nprint(sys.path)\nimport helpers\n\ndef main():\n    helpers.go()\n")).toEqual([]);
        expect(await calls("import sys\nglobals()['print'] = sys.path.append\nprint(sys.path)\nimport helpers\n\ndef main():\n    helpers.go()\n")).toEqual([]);
    });

    it("links no method annotation naming a class its class binds below it, deferred or not; one above it names the nested class", async () => {
        const below = "class Mode:\n    def describe(self):\n        pass\n\nclass Config:\n    def show(self, m: Mode):\n        m.describe()\n\n    class Mode:\n        def describe(self):\n            pass\n";
        expect(await targets({ "a.py": `from __future__ import annotations\n\n${below}` })).toEqual([]);
        expect(await targets({ "a.py": below })).toEqual([]);
        const above = "class Mode:\n    def describe(self):\n        pass\n\nclass Config:\n    class Mode:\n        def describe(self):\n            pass\n\n    def show(self, m: Mode):\n        m.describe()\n";
        expect(await targets({ "a.py": above })).toEqual(["a.py:10 type a.py:6", "a.py:11 call a.py:7"]);
    });

    it("reads a class body's annotation as deferred annotations do: under `from __future__ import annotations` the nested class below it; without, where the Python version decides, nothing", async () => {
        const body = "class Mode:\n    def describe(self):\n        pass\n\nclass Config:\n    mode: Mode\n\n    class Mode:\n        def describe(self):\n            pass\n\n    def show(self):\n        self.mode.describe()\n";
        expect((await targets({ "a.py": `from __future__ import annotations\n\n${body}` })).filter((l) => / (call|type) /.test(l))).toEqual(["a.py:8 type a.py:10", "a.py:15 call a.py:11"]);
        expect(await targets({ "a.py": body })).toEqual([]);
    });
});
