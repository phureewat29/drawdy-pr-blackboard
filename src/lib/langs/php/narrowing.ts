/**
 * A test of a value's class narrows it: after `if ($rule instanceof Multi)`, `$rule->m()` is Multi's m. Branches
 * aren't read: every test of an expression in its outermost function counts, keyed by its text, as PHPStan keys them.
 */

import { getOrThrow, groupToMap } from "../../core/maps.ts";
import { perKey } from "../../core/memo.ts";
import { child, children, isComment, namedChildren, prevSibling, subtree, textOf, type Flat } from "../../engine/syntax.ts";
import { classNameNode, functionAround, isInstanceof, nameText } from "./nodes.ts";
import { CALLS } from "./rules.ts";

/** `cls`: a class name's node, an expression whose class it is compared with (`$a === $b`), or "?" when not known. */
type Test = [cls: number | "?", at: number];

type Tests = Map<string, Test[]>;

type Tested = [e: number, cls: number | "?"];

const unwrap = (t: Flat, n: number): number => (t.type[n] === "parenthesized_expression" ? unwrap(t, namedChildren(t, n)[0] ?? -1) : n);

const keyOf = (t: Flat, n: number): string => {
    const x = unwrap(t, n);
    return x < 0 ? "" : textOf(t, x).replace(/\s+/g, "").replace(/\?->/g, "->");
};

/** Values no object is: compared with one, they narrow no class. */
const SCALAR = /^(integer|float|string|encapsed_string|heredoc|nowdoc|boolean|null|array_creation_expression)$/;

const argumentsOf = (t: Flat, call: number): number[] => namedChildren(t, namedChildren(t, call).find((c) => t.type[c] === "arguments") ?? -1);

const argsOf = (t: Flat, call: number): number[] => argumentsOf(t, call).map((a) => namedChildren(t, a).find((c) => t.field[c] !== "name") ?? -1);

/** A named argument (`f(needle: $x)`) makes the positions say nothing. */
const named = (t: Flat, call: number): boolean => argumentsOf(t, call).some((a) => child(t, a, "name") >= 0);

/** Lowercase; "" for a callable value's call. */
export const callName = (t: Flat, call: number): string => {
    if (t.type[call] === "object_creation_expression") return "__construct";
    const name = nameText(t, child(t, call, t.type[call] === "function_call_expression" ? "function" : "name"));
    return name.slice(name.lastIndexOf("\\") + 1).toLowerCase();
};

/** A class an argument names: `Foo::class` (its name's node, "?" for `static::class` or `$x::class`), or "?" for a string written as a namespaced class name; -1 for none. */
const classArg = (t: Flat, a: number): number | "?" => {
    const [scope, constant] = t.type[a] === "class_constant_access_expression" ? namedChildren(t, a) : [];
    if (constant === undefined) return /^(string|encapsed_string)$/.test(t.type[a]) && /^["']\\*\w+(\\+\w+)+["']$/.test(textOf(t, a)) ? "?" : -1;
    if (textOf(t, constant).toLowerCase() !== "class") return -1;
    return classNameNode(t, scope) >= 0 ? scope : "?";
};

/** PHP's functions that test a class: their first argument's, or each one's where one is named. */
const CLASS_FUNCTIONS = /^(is_a|is_subclass_of|get_class|get_debug_type|get_parent_class|in_array)$/;

/** PHPUnit's, webmozart/assert's and beberlei/assert's class assertions, whose class may come in a variable (`nullOrIsInstanceOf`, `isAOf`). */
const ASSERTS = /instanceof|isaof|isanyof/;

const SAME = /^(assert(not)?same|(not|nullor)?same)$/;

/** `$a === $b`: each has the other's class; a scalar narrows none, and a constant's class isn't known. */
const same = (t: Flat, a: number, b: number): Tested[] => {
    const [x, y] = [unwrap(t, a), unwrap(t, b)];
    return [[x, y], [y, x]].filter(([, other]) => other >= 0 && !SCALAR.test(t.type[other])).map(([e, other]): Tested => [e, classNameNode(t, other) >= 0 ? "?" : other]);
};

const binary = (t: Flat, n: number): Tested[] => {
    if (isInstanceof(t, n)) {
        const right = child(t, n, "right");
        return [[child(t, n, "left"), classNameNode(t, right) >= 0 ? right : "?"]];
    }
    return /^[!=]==$/.test(t.type[child(t, n, "operator")]) ? same(t, child(t, n, "left"), child(t, n, "right")) : [];
};

/** A `match` arm compares its subject with each condition by identity. */
const arm = (t: Flat, n: number): Tested[] => namedChildren(t, child(t, n, "conditional_expressions")).flatMap((c) => same(t, child(t, t.parent[t.parent[n]], "condition"), c));

/** `assertSame($a, $e)` narrows `$e` as `$e === $a` does; given by name (`actual: $e`), neither is known. */
const identity = (t: Flat, args: number[], byName: boolean): Tested[] => {
    if (byName) return args.map((a): Tested => [a, "?"]);
    return args.length > 1 ? same(t, args[0], args[1]) : [];
};

/** A call given a class and other values (`assertInstanceOf(Foo::class, $x)`) may assert their class in its PHPDoc. */
const call = (t: Flat, n: number): Tested[] => {
    const args = argsOf(t, n);
    const name = callName(t, n);
    const byName = named(t, n);
    const tested = byName ? args : args.slice(0, 1);
    const classTested = t.type[n] === "function_call_expression" && CLASS_FUNCTIONS.test(name) ? tested : [];
    const classes = args.map((a) => classArg(t, a)).filter((c) => c !== -1);
    const given = classes.length > 0 || ASSERTS.test(name) ? args.filter((a) => classArg(t, a) === -1) : [];
    return [
        ...classTested.map((a): Tested => [a, "?"]),
        ...(SAME.test(name) ? identity(t, args, byName) : []),
        ...given.flatMap((a) => (classes.length > 0 ? classes : ["?" as const]).map((c): Tested => [a, c])),
    ];
};

/** `$this->input = new ArrayInput(…)`: an assigned property holds the value's class there, not only its declared one. */
const assigned = (t: Flat, n: number): Tested[] => {
    const left = child(t, n, "left");
    return /property_access|member_access/.test(t.type[left]) ? [[left, "?"]] : [];
};

/** `$x::class`, which may be compared. */
const classConstant = (t: Flat, n: number): Tested[] => {
    const [scope, constant] = namedChildren(t, n);
    return constant !== undefined && textOf(t, constant).toLowerCase() === "class" && classNameNode(t, scope) < 0 && t.type[scope] !== "relative_scope" ? [[scope, "?"]] : [];
};

const TESTERS: ReadonlyMap<string, (t: Flat, n: number) => Tested[]> = new Map([
    ["binary_expression", binary],
    ["match_conditional_expression", arm],
    ["function_call_expression", call],
    ...[...CALLS].map((type) => [type, call] as const),
    ["assignment_expression", assigned],
    ["class_constant_access_expression", classConstant],
]);

/** `($r = $node->rule()) instanceof Multi` tests `$r` and what it was given too. */
const testedBy = (t: Flat, e: number): number[] => {
    const x = unwrap(t, e);
    if (x < 0) return [];
    return t.type[x] === "assignment_expression" ? [x, ...testedBy(t, child(t, x, "left")), ...testedBy(t, child(t, x, "right"))] : [x];
};

const testsIn = perKey<Flat, number, Tests>(new Map(), (t, root) => {
    const tests = subtree(t, root).filter((n) => TESTERS.has(t.type[n])).flatMap((n) => getOrThrow(TESTERS, t.type[n])(t, n).flatMap(([e, cls]) => testedBy(t, e).map((x): [string, Test] => [keyOf(t, x), [cls, n]])));
    return new Map([...groupToMap(tests, ([key]) => key)].map(([key, pairs]) => [key, pairs.map(([, test]) => test)]));
});

/** The outermost function a node is in, closures inside it included; outside any function, the file (0). */
const rootOf = (t: Flat, e: number): number => {
    const fn = functionAround(t, e);
    if (fn < 0) return 0;
    const outer = rootOf(t, fn);
    return outer > 0 ? outer : fn;
};

export const testsWith = (t: Flat, e: number): Test[] => testsIn(t, rootOf(t, e)).get(keyOf(t, e)) ?? [];

export const testsOf = (t: Flat, e: number): (number | "?")[] => testsWith(t, e).map(([cls]) => cls);

/** Leaves out the test `from` makes (the comparison the expression was found in). */
export const otherTests = (t: Flat, e: number, from: number): Test[] => testsWith(t, e).filter(([, at]) => at !== from);

/** `on`: the key of what it is called on, `$this` for a `::` call; `args`: its arguments' keys. */
type Call = { node: number; name: string; on: string; args: string[]; named: boolean };

const onKey = (t: Flat, n: number): string => {
    const object = child(t, n, "object");
    if (object >= 0) return keyOf(t, object);
    return t.type[n] === "scoped_call_expression" ? "$this" : "";
};

const callsIn = perKey<Flat, number, Call[]>([], (t, root) =>
    subtree(t, root).filter((n) => t.type[n] === "function_call_expression" || t.type[n] === "object_creation_expression" || CALLS.has(t.type[n])).map((n) => ({ node: n, name: callName(t, n), on: onKey(t, n), args: argsOf(t, n).map((a) => keyOf(t, a)), named: named(t, n) }))
);

/** What a PHPDoc asserts the type of: a parameter's position (-1 for `$this`, -2 for one not found) and the rest of the expression (`->cache`). */
export type Assertion = [at: number, rest: string];

/** `@phpstan-assert Foo $x`, `@psalm-assert-if-true Foo $x->rule`, and `@phpstan-this-out Foo` or `self-out`, an assertion on `$this` after the call. */
const ASSERT_TAG = /@(?:phpstan|psalm)-(?:assert\S*[^$\n]*\$(\w+)((?:->\w+(?:\(\))?)*)|(?:this|self)-out\s+([^\s<]+))/g;

/** What a function's or method's PHPDoc, before it or after its attributes, asserts; a this-out that keeps the class (`static<T>`) asserts nothing. */
export const assertionsOf = (t: Flat, decl: number): Assertion[] => {
    const doc = [prevSibling(t, decl), ...children(t, decl)].filter((d) => d >= 0 && isComment(t, d)).map((d) => textOf(t, d)).join("\n");
    const params = namedChildren(t, child(t, decl, "parameters")).map((x) => textOf(t, child(t, x, "name")).slice(1));
    const at = (v: string): number => {
        if (v === "this") return -1;
        const i = params.indexOf(v);
        return i < 0 ? -2 : i;
    };
    return [...doc.matchAll(ASSERT_TAG)].flatMap(([, v = "this", rest = "", out]): Assertion[] => (/^(\$this|static|self)$/i.test(out ?? "") ? [] : [[at(v), rest]]));
};

const assertedKeys = (c: Call, at: number): string[] => {
    if (at === -1) return [c.on];
    return c.named || at < 0 ? c.args : [c.args[at]];
};

/** Whether a call in the expression's outermost function, but `except`, asserts its type: one whose name's PHPDoc asserts it of `$this`, a parameter or what hangs off one (`$this->cache`). */
export const assertedOn = (t: Flat, e: number, asserted: ReadonlyMap<string, Assertion[]>, except = -1): boolean => {
    const key = keyOf(t, e).toLowerCase();
    return asserted.size > 0 && callsIn(t, rootOf(t, e)).some((c) => c.node !== except && (asserted.get(c.name) ?? []).some(([at, rest]) => assertedKeys(c, at).some((k) => `${k}${rest}`.toLowerCase() === key)));
};

/** Calls in the outermost function given the expression, or what it hangs off (`$this` for `$this->item`), as an argument. */
export const passesOf = (t: Flat, e: number): number[] => {
    const key = keyOf(t, e);
    return callsIn(t, rootOf(t, e))
        .filter((c) => c.args.some((k) => key === k || key.startsWith(`${k}->`)))
        .map((c) => c.node);
};
