import { describe, expect, it } from "@jest/globals";
import { index, links, targets, units } from "../../../test/rules.ts";

describe("Rust's units", () => {
    it("name a method with its type, an impl block by what it implements, and take the attributes above an item", async () => {
        const f = await index(
            "src/req.rs",
            "/// A request.\n#[derive(Debug)]\npub struct Request {\n    id: u32,\n}\n\nimpl Request {\n    #[inline]\n    pub fn new(id: u32) -> Self {\n        Request { id }\n    }\n}\n\nimpl fmt::Display for Request {\n    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {\n        Ok(())\n    }\n}\n\nfn helper() {}\n"
        );
        expect(units(f)).toEqual(["type Request 1-5", "impl Request 7-12", "Request::new() 8-11", "impl Display for Request 14-18", "Request::fmt() 15-17", "helper() 20-20"]);
    });
});

describe("Rust's links", () => {
    it("reaches the type's inherent methods through self, Self and the type's name, and the module's functions by name", async () => {
        const found = await links({
            "src/a.rs": "struct S;\n\nimpl S {\n    fn new() -> Self {\n        Self::check();\n        S::check();\n        helper();\n        S\n    }\n\n    fn check() {}\n\n    fn run(&self) {\n        self.go();\n    }\n\n    fn go(&self) {}\n}\n\nfn helper() {}\n",
        });
        expect(found).toEqual(["src/a.rs:5 call S::check()", "src/a.rs:6 call S::check()", "src/a.rs:7 call helper()", "src/a.rs:14 call S::go()"]);
    });

    it("lends nothing from a trait impl, and reads no macro but the standard expression macros", async () => {
        const found = await links({
            "src/a.rs": 'struct S;\n\nimpl fmt::Display for S {\n    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {\n        Ok(())\n    }\n}\n\nfn helper() -> u32 { 1 }\n\nfn run(s: &S) {\n    s.fmt(f);\n    my_macro!(helper());\n    println!("{}", helper());\n}\n\nfn shadow() {\n    let helper = |x: u32| x;\n    helper(2);\n}\n',
        });
        expect(found).toEqual(["src/a.rs:11 type type S", "src/a.rs:14 call helper()"]);
    });

    it("draws nothing, and ends, where an impl's type names `Self`", async () => {
        const inner = await links({ "src/a.rs": "struct S;\n\nimpl Self::Inner {\n    fn run(&self) {\n        self.go();\n    }\n    fn go(&self) {}\n}\n" });
        const traitImpl = await links({ "src/a.rs": "struct S;\n\nimpl Tr for Self::Inner {\n    fn run(&self) {\n        self.go();\n    }\n}\n" });
        expect([inner, traitImpl]).toEqual([[], []]);
    });

    it("sees an inline module's parent only through `use super::*`", async () => {
        const found = await links({ "src/a.rs": "fn helper() {}\n\nmod inner {\n    fn run() { helper(); }\n}\n\nmod tests {\n    use super::*;\n    fn check() { helper(); }\n}\n" });
        expect(found).toEqual(["src/a.rs:9 call helper()"]);
    });

    it("sees a `let` only after its statement: above it, and in its own value, the name is the one outside", async () => {
        const found = await links({
            "src/a.rs": "struct Raw;\n\nimpl Raw {\n    fn check(&self) {}\n    fn wrap(self) -> Msg { Msg }\n}\n\nstruct Msg;\n\nimpl Msg {\n    fn check(&self) {}\n}\n\nfn handle(msg: Raw) {\n    msg.check();\n    let msg = msg.wrap();\n    msg.check();\n}\n",
        });
        expect(found.filter((l) => l.includes(" call "))).toEqual(["src/a.rs:15 call Raw::check()", "src/a.rs:16 call Raw::wrap()", "src/a.rs:17 call Msg::check()"]);
    });

    it("reads no declaration's own name as a use: an associated item's, an enum variant's", async () => {
        const found = await links({
            "src/a.rs": "pub struct Parser {\n    pos: usize,\n}\n\nimpl Parser {\n    pub fn parse(&self) -> u32 {\n        1\n    }\n}\n\ntrait Visit {\n    fn visit(&self);\n    type Out;\n}\n\npub fn parse(src: &str) -> u32 {\n    0\n}\n\npub fn visit() {}\n\npub struct Ident;\n\npub struct Out;\n\npub enum Token {\n    Ident,\n    Number(u32),\n}\n",
        });
        expect(found).toEqual([]);
    });

    it("reads in a macro's tokens only calls, and never a name its tokens bind: a closure's parameter, a named format argument, a `matches!` pattern", async () => {
        const found = await links({
            "src/a.rs": 'fn config() -> u32 { 0 }\nfn path() -> String { String::new() }\nfn value() -> u32 { 0 }\nenum E { A(u32) }\n\nfn check(configs: &[u32], p: &str, e: E) {\n    assert!(configs.iter().all(|config| *config > 0));\n    println!("{path}", path = p);\n    assert!(matches!(e, E::A(value) if value > 0));\n    println!("{}", value());\n}\n',
        });
        expect(found).toEqual(["src/a.rs:6 type type E", "src/a.rs:10 call value()"]);
    });

    it("takes `self` and `Self` in an impl inside a function as that impl's, which has no card", async () => {
        const found = await links({
            "src/a.rs": "struct Outer;\n\nimpl Outer {\n    fn helper(&self) {}\n\n    fn build(&self) {\n        struct Local;\n        impl Local {\n            fn go(&self) {\n                self.helper();\n                Self::make();\n            }\n            fn helper(&self) {}\n            fn make() {}\n        }\n    }\n\n    fn make() {}\n}\n",
        });
        expect(found.filter((l) => l.includes(" call "))).toEqual([]);
    });

    it("types a field where it is written: a generic struct's parameter, never a same-named type", async () => {
        const found = await links({ "src/a.rs": "struct Node;\n\nimpl Node {\n    fn visit(&self) {}\n}\n\nstruct Tree<Node> {\n    root: Node,\n}\n\nimpl<N> Tree<N> {\n    fn walk(&self) {\n        self.root.visit();\n    }\n}\n" });
        expect(found).toEqual([]);
    });

    it("links `x.f()` to an inherent `&self` method only when no trait's by-value `f(self)` may come first (one in the files, or the standard library's), or when x is `self` taken by reference", async () => {
        const found = await links({
            "src/a.rs": "struct Foo;\n\nimpl Foo {\n    fn consume(&self) {}\n    fn count(&self) -> usize { 0 }\n    fn size(&self) -> usize { 0 }\n    fn go(&self) {\n        self.count();\n    }\n}\n\ntrait Take {\n    fn consume(self);\n}\n\nimpl Take for Foo {\n    fn consume(self) {}\n}\n\nfn run(f: Foo) {\n    f.consume();\n    f.count();\n    f.size();\n    Foo::consume(&f);\n}\n",
        });
        expect(found.filter((l) => l.includes(" call "))).toEqual(["src/a.rs:8 call Foo::count()", "src/a.rs:23 call Foo::size()", "src/a.rs:24 call Foo::consume()"]);
    });

    it("probes `x.f()` as rustc does: a `&mut self` receiver finds a trait's `f(&mut self)` or `f(self)` before an inherent `f(&self)`, and the standard library's Write, Read and by-value methods count", async () => {
        const log = await links({
            "src/log.rs": "use std::io::{self, Write};\n\npub struct Log;\n\nimpl Log {\n    pub fn flush(&self) {}\n}\n\nimpl Write for Log {\n    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {\n        Ok(buf.len())\n    }\n    fn flush(&mut self) -> io::Result<()> {\n        Ok(())\n    }\n}\n\nimpl Log {\n    pub fn close(&mut self) {\n        self.flush();\n    }\n    pub fn peek(&self) {\n        self.flush();\n    }\n}\n",
        });
        expect(log.filter((l) => l.includes(" call "))).toEqual(["src/log.rs:23 call Log::flush()"]);
        const pos = await links({
            "src/pos.rs": "#[derive(Clone, Copy)]\npub struct Pos(u32);\n\npub trait Shift {\n    fn shift(self) -> Pos;\n}\n\nimpl Shift for Pos {\n    fn shift(self) -> Pos {\n        self\n    }\n}\n\nimpl Pos {\n    pub fn shift(&self) -> Pos {\n        *self\n    }\n    pub fn step(&mut self) {\n        self.shift();\n    }\n}\n",
        });
        expect(pos.filter((l) => l.includes(" call "))).toEqual([]);
        const buf = await links({
            "src/buf.rs": "use std::io::{self, Read};\n\npub struct Buf(Vec<u8>);\n\nimpl Buf {\n    pub fn bytes(&self) -> &[u8] {\n        &self.0\n    }\n}\n\nimpl Read for Buf {\n    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {\n        Ok(0)\n    }\n}\n\npub fn count(b: Buf) -> usize {\n    b.bytes().count()\n}\n",
        });
        expect(buf.filter((l) => l.includes(" call "))).toEqual([]);
    });

    it("never resolves a receiver a macro's nested tokens bind: a destructured closure parameter, `if let`, a `match` arm", async () => {
        const found = await targets({
            "src/check.rs": "pub struct Version;\n\nimpl Version {\n    pub fn parse() -> Version {\n        Version\n    }\n    pub fn check(&self) -> bool {\n        true\n    }\n}\n\npub struct Entry;\n\nimpl Entry {\n    pub fn check(&self) -> bool {\n        false\n    }\n}\n\npub fn all_ok(pairs: Vec<(u32, Entry)>, opt: Option<Entry>) {\n    let v = Version::parse();\n    assert!(pairs.iter().all(|(_, v)| v.check()));\n    assert!(if let Some(v) = &opt { v.check() } else { true });\n    println!(\"{}\", match &opt { Some(v) => v.check(), None => false });\n    assert!(v.check());\n}\n",
        });
        expect(found.filter((l) => l.includes(" call "))).toEqual(["src/check.rs:21 call src/check.rs:4", "src/check.rs:25 call src/check.rs:7"]);
    });

    it("lets a trait method of any mode come first for a receiver of another type: `self: Box<Self>`, `self: Rc<Self>`, `&&T`", async () => {
        const boxed = await links({
            "src/name.rs": "pub struct Name(String);\n\nimpl Name {\n    pub fn as_ref(&self) -> &str {\n        &self.0\n    }\n    pub fn describe(&self) {}\n    pub fn into_label(self: Box<Self>) -> usize {\n        self.describe();\n        let n: &Name = self.as_ref();\n        n.0.len()\n    }\n    pub fn shared(self: std::rc::Rc<Self>) {\n        self.as_ref();\n    }\n}\n",
        });
        expect(boxed.filter((l) => l.includes(" call "))).toEqual(["src/name.rs:9 call Name::describe()"]);
        const double = await links({
            "src/a.rs": "use std::fmt;\n\npub struct Foo;\n\nimpl fmt::Display for Foo {\n    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {\n        write!(f, \"foo\")\n    }\n}\n\nimpl Foo {\n    pub fn to_string(&self) -> String {\n        String::new()\n    }\n}\n\npub fn show(x: &&Foo) -> String {\n    x.to_string()\n}\n\npub fn once(x: &Foo) -> String {\n    x.to_string()\n}\n",
        });
        expect(double.filter((l) => l.includes(" call "))).toEqual(["src/a.rs:22 call Foo::to_string()"]);
    });

    it("gives a typed parameter its receiver mode, as `self` has one: `&T`, `&mut T`, `T`", async () => {
        const found = await targets({
            "src/d.rs": "pub struct Table;\n\nimpl Table {\n    pub fn find(&self, k: u32) -> Option<u32> {\n        None\n    }\n    pub fn len(&self) -> usize {\n        0\n    }\n    pub fn add(&mut self, k: u32) {}\n    pub fn next(&mut self) -> Option<u32> {\n        None\n    }\n    pub fn count(&self) -> usize {\n        0\n    }\n}\n\npub fn outside(t: &Table, m: &mut Table, v: Table) {\n    t.find(1);\n    t.len();\n    m.add(1);\n    m.next();\n    m.find(1);\n    v.len();\n    v.count();\n}\n",
        });
        // `m.find`: Iterator's `find(&mut self)` would come first; `v.count`: Iterator's `count(self)`.
        expect(found.filter((l) => l.includes(" call "))).toEqual(["src/d.rs:20 call src/d.rs:4", "src/d.rs:21 call src/d.rs:7", "src/d.rs:22 call src/d.rs:10", "src/d.rs:23 call src/d.rs:11", "src/d.rs:25 call src/d.rs:7"]);
    });

    it("reads a `|` in a macro's tokens as a closure's but right after an operand: `async |v|`, `&mut |v|`, `break |v|` bind v", async () => {
        const pre = "pub struct Version;\n\nimpl Version {\n    pub fn parse() -> Version {\n        Version\n    }\n    pub fn check(&self) -> bool {\n        true\n    }\n}\n\npub fn run<F>(f: F) -> bool {\n    true\n}\n\n";
        const found = await targets({
            "src/a.rs": `${pre}pub fn probe() -> Version {\n    let v = Version::parse();\n    assert!(run(async |v| v.check()));\n    assert!(run(&mut |v: &Version| v.check()));\n    assert!(run(loop { break |v: &Version| v.check(); }));\n    assert!(run(move |v: &Version| v.check()));\n    v\n}\n`,
        });
        expect(found.filter((l) => l.endsWith(":7"))).toEqual([]);
        // A label's name and an attribute's group end no operand.
        const marked = await targets({
            "src/a.rs": `${pre}pub fn probe() -> Version {\n    let v = Version::parse();\n    assert!(run('outer: loop { break 'outer |v: &Version| v.check(); }));\n    assert!(run(#[allow(unused)] |v: &Version| v.check()));\n    v\n}\n`,
        });
        expect(marked.filter((l) => l.endsWith(":7"))).toEqual([]);
    });

    it("reads a `|` in a macro's tokens as a closure's only where a closure can start: a bitwise or binds nothing", async () => {
        const found = await targets({
            "src/n.rs": "pub struct Version;\n\nimpl Version {\n    pub fn parse() -> Version {\n        Version\n    }\n    pub fn check(&self) -> bool {\n        true\n    }\n}\n\npub fn flags(a: u32, b: u32, list: Vec<u32>) {\n    let v = Version::parse();\n    assert!(a | b > 0 && v.check());\n    assert!(list.iter().all(|x| *x > 0 && v.check()));\n    assert!(list.iter().all(|v| v.check()));\n    assert!(list.iter().map(move |v| v.check()).count() > 0);\n}\n",
        });
        expect(found.filter((l) => l.includes(" call ") && l.endsWith(":7"))).toEqual(["src/n.rs:14 call src/n.rs:7", "src/n.rs:15 call src/n.rs:7"]);
        // A primitive type ends an operand: `x as u32 | 1` is a bitwise or.
        const cast = await targets({ "src/c.rs": "pub struct Version;\n\nimpl Version {\n    pub fn flags(&self) -> u32 {\n        0\n    }\n}\n\npub fn mask(x: u8, v: Version) {\n    assert_eq!(x as u32 | 1, v.flags());\n}\n" });
        expect(cast.filter((l) => l.includes(" call "))).toEqual(["src/c.rs:10 call src/c.rs:4"]);
    });

    it("lends an impl for some of a type's instances only to a receiver proven one of them: `self`, `Self`, a name written with the same arguments (typst#4505's `Packed<FlowElem>`)", async () => {
        const found = await targets({
            "src/flow.rs":
                "use crate::foundations::Packed;\nuse crate::model::ParElem;\n\npub struct FlowElem;\n\nimpl Packed<FlowElem> {\n    pub fn layout(&self) -> u32 {\n        self.measure()\n    }\n\n    fn measure(&self) -> u32 {\n        Self::size(self)\n    }\n\n    fn size(&self) -> u32 {\n        0\n    }\n\n    fn same(&self, other: &Self) -> u32 {\n        other.size()\n    }\n}\n\nimpl std::fmt::Debug for Packed<FlowElem> {\n    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {\n        self.layout();\n        Ok(())\n    }\n}\n\npub fn handle(par: &Packed<ParElem>, flow: &'static Packed<FlowElem>, flows: &[Packed<FlowElem>]) -> u32 {\n    par.layout();\n    flow.layout();\n    Packed::layout(flow);\n    flows[0].layout()\n}\n\nimpl std::fmt::Display for &Packed<FlowElem> {\n    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {\n        self.size();\n        Ok(())\n    }\n}\n",
        });
        // `par` is a `Packed<ParElem>`; `Packed::layout` and `flows[0]` don't say which instance.
        expect(found.filter((l) => l.includes(" call "))).toEqual(["src/flow.rs:8 call src/flow.rs:11", "src/flow.rs:12 call src/flow.rs:15", "src/flow.rs:20 call src/flow.rs:15", "src/flow.rs:26 call src/flow.rs:7", "src/flow.rs:33 call src/flow.rs:7", "src/flow.rs:40 call src/flow.rs:15"]);
    });

    it("reads an impl's own parameter as any type, and an argument left out as the default the type's declaration gives: `impl<T> Once<T, ()>` lends to `Self` in `impl<T> Default for Once<T, ()>`, a `Once<u8, ()>` and a `Once<u8>`, not a `Once<u8, fn(u8) -> u8>` (bun#30412's `Once`)", async () => {
        const found = await targets({
            "src/once.rs":
                "pub struct Once<T, F = ()> {\n    v: Option<T>,\n    f: F,\n}\n\nimpl<T> Once<T, ()> {\n    pub const fn new() -> Self {\n        todo!()\n    }\n\n    pub fn peek(&self) -> Option<&T> {\n        None\n    }\n}\n\nimpl<T> Default for Once<T, ()> {\n    fn default() -> Self {\n        Self::new()\n    }\n}\n\npub fn read(a: &Once<u8, ()>, b: &Once<u8, fn(u8) -> u8>, c: &Once<u8>) {\n    a.peek();\n    b.peek();\n    c.peek();\n}\n",
        });
        expect(found.filter((l) => l.includes(" call "))).toEqual(["src/once.rs:18 call src/once.rs:7", "src/once.rs:23 call src/once.rs:11", "src/once.rs:25 call src/once.rs:11"]);
        // A default that names another parameter, or one declared in another module, isn't read.
        const other = await targets({
            "src/pair.rs":
                "use crate::cell::Cell;\n\npub struct Pair<T, U = T>(T, U);\n\nimpl Pair<u8, u8> {\n    pub fn sum(&self) -> u8 {\n        0\n    }\n}\n\nimpl Cell<u8, ()> {\n    pub fn get(&self) -> u8 {\n        0\n    }\n}\n\npub fn read(p: &Pair<u8>, c: &Cell<u8>) {\n    p.sum();\n    c.get();\n}\n",
        });
        expect(other.filter((l) => l.includes(" call "))).toEqual([]);
    });

    it("lends an impl for every instance to any receiver, but not to one written with more arguments than the impl: those it leaves out are defaults the receiver may not share", async () => {
        const found = await targets({
            "src/buf.rs":
                "pub struct Global;\npub struct Arena;\n\npub struct Buf<T, A = Global>(T, A);\n\nimpl<T> Buf<T> {\n    pub fn put(&mut self, v: T) {}\n}\n\nimpl<T, A> Buf<T, A> {\n    pub fn make() -> Self {\n        todo!()\n    }\n\n    pub fn size(&self) -> usize {\n        self.cells()\n    }\n\n    fn cells(&self) -> usize {\n        0\n    }\n}\n\npub struct Cfg<T = u8>(T);\n\nimpl Cfg {\n    pub fn level(&self) -> u32 {\n        0\n    }\n}\n\npub fn fill(a: &mut Buf<u8>, b: &mut Buf<u8, Arena>, c: &Cfg, d: &Cfg<u16>) {\n    a.put(1);\n    b.put(1);\n    a.size();\n    b.size();\n    c.level();\n    d.level();\n    let e = Buf::make();\n    e.size();\n}\n",
        });
        // `b.put`: `impl<T> Buf<T>` is for the default allocator; `d.level`: `impl Cfg` is for the default `u8`.
        expect(found.filter((l) => l.includes(" call "))).toEqual([
            "src/buf.rs:16 call src/buf.rs:19",
            "src/buf.rs:33 call src/buf.rs:7",
            "src/buf.rs:35 call src/buf.rs:15",
            "src/buf.rs:36 call src/buf.rs:15",
            "src/buf.rs:37 call src/buf.rs:27",
            "src/buf.rs:39 call src/buf.rs:11",
            "src/buf.rs:40 call src/buf.rs:15",
        ]);
    });

    it("compares a receiver's type arguments with an impl's only where their names mean the same declarations: not a function's type parameter, a block's `use` or another module's", async () => {
        const found = await targets({
            "src/scope.rs":
                "use crate::model::Elem;\n\npub struct Packed<T>(T);\n\nimpl Packed<Elem> {\n    pub fn show(&self) {}\n}\n\npub fn plain(x: &Packed<Elem>) {\n    x.show();\n}\n\npub fn generic<Elem>(x: &Packed<Elem>) {\n    x.show();\n}\n\npub fn local(x: &Packed<Elem>) {\n    use crate::other::Elem;\n    let y: &Packed<Elem> = todo!();\n    y.show();\n}\n\nmod inner {\n    use super::*;\n    use crate::other::Elem;\n\n    pub fn nested(x: &Packed<Elem>) {\n        x.show();\n    }\n}\n",
        });
        expect(found.filter((l) => l.includes(" call "))).toEqual(["src/scope.rs:10 call src/scope.rs:6"]);
    });

    it("reads a parenthesized value's type past a comment in the parentheses", async () => {
        const found = await links({ "src/a.rs": "struct S {\n    n: u32,\n}\n\nimpl S {\n    fn run(&self) {}\n}\n\nfn main() {\n    let a = (/* the one */ S { n: 1 });\n    a.run();\n}\n" });
        expect(found).toEqual(["src/a.rs:10 type type S", "src/a.rs:11 call S::run()"]);
    });
});
