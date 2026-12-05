import { lookup, pushTo } from "../../core/maps.ts";
import { ancestorOfType, child, childOfType, namedChildren, type Flat } from "../../engine/syntax.ts";
import { LIB_CASTERS } from "./library.ts";
import type { KFile } from "./model.ts";
import { argOf, callOf, genericRead, initOf, innermostCode, lastName, nameOf, navOf, opCallOf, operatorOf, unwrap, valueRead, type Nav } from "./nodes.ts";

/**
 * A cast at `at`, leaving out `own`. `call`: only when a call of a function with a contract would make it; `scope`: the
 * code it reaches when only there; `read`: a property read by its name alone, which reaches `readScope`'s code (-1
 * each: none).
 */
export type Cast = { at: number; own: number; call: number; scope: number; read: number };

const WHEN: ReadonlySet<string> = new Set(["when_expression"]);

/** `aliases`: the locals that alias a value (`val y = x`, `when (val y = x)`). */
type Recorder = {
    t: Flat;
    casters: ReadonlySet<string>;
    aliases: [string, string][];
    put: (name: string, c: Partial<Cast> & { at: number; own: number }) => void;
    /** A cast at `at` of what an expression reads by its last name, by `call` (-1: none). */
    add: (at: number, e: number, call?: number) => void;
};

const createRecorder = (t: Flat, casters: ReadonlySet<string>) => {
    const out = new Map<string, Cast[]>();
    const put: Recorder["put"] = (name, c) => pushTo(out, name, { call: -1, scope: -1, read: -1, ...c });
    const add: Recorder["add"] = (at, e, call = -1) => {
        const x = unwrap(t, e);
        const name = x >= 0 ? lastName(t, x) : null;
        if (name !== null) put(name, { at, own: x, call });
    };
    const r: Recorder = { t, casters, aliases: [], put, add };
    return { r, out };
};

/** A `when`'s subject, which an entry's test checks: `when (x)`, and `when (val y = x)`'s y and x. */
const recordSubject = (r: Recorder, x: number, call = -1): void => {
    const { t } = r;
    const w = ancestorOfType(t, x, WHEN);
    const subj = w >= 0 ? childOfType(t, w, "when_subject") : -1;
    const e = subj >= 0 ? (namedChildren(t, subj).find((c) => t.type[c] !== "annotation") ?? -1) : -1;
    if (e < 0) return;
    if (t.type[e] !== "variable_declaration") {
        r.add(x, e, call);
        return;
    }
    const id = childOfType(t, e, "identifier");
    if (id >= 0) r.put(nameOf(t, id), { at: x, own: -1, call });
    const init = namedChildren(t, subj).find((c) => c !== e && t.type[c] !== "annotation") ?? -1;
    if (init >= 0) r.add(x, init, call);
};

const recordChecked = (r: Recorder, x: number): void => {
    const { t, casters } = r;
    r.add(x, namedChildren(t, x)[0] ?? -1);
    if (t.type[x] !== "assignment" || operatorOf(t, x) !== "=") return;
    // A property set calls its setter, which may have a contract on what it's set to, unless it's proven one without (as the property's own read is).
    const left = unwrap(t, namedChildren(t, x)[0] ?? -1);
    const name = left >= 0 ? lastName(t, left) : null;
    if (name !== null && name !== "this" && (t.type[left] === "navigation_expression" || valueRead(t, left))) r.add(x, namedChildren(t, x)[1] ?? -1, casters.has(name) ? -1 : left);
};

const recordAlias = (r: Recorder, x: number): void => {
    const { t } = r;
    const v = childOfType(t, x, "variable_declaration");
    const id = v >= 0 ? childOfType(t, v, "identifier") : -1;
    const init = unwrap(t, initOf(t, x));
    const to = init >= 0 ? lastName(t, init) : null;
    if (id >= 0 && to !== null) r.aliases.push([nameOf(t, id), to]);
};

const calleeName = (t: Flat, callee: number, nav: Nav | null): string => {
    if (nav) return nameOf(t, nav.name);
    return t.type[callee] === "identifier" ? nameOf(t, callee) : "";
};

/**
 * A call with type arguments may be a contract's (`assertIs<T>(x)`), and so may a call of a function read with one.
 * Any other call may be of a function not read with a contract (`require(isOk(x))`, `x.assertOk()`, whose `returns()`
 * holds wherever the call stands): a cast unless `castByCall` proves it has none.
 */
const recordCall = (r: Recorder, x: number): void => {
    const { t, casters } = r;
    const call = callOf(t, x);
    if (!call) return;
    const nav = t.type[call.callee] === "navigation_expression" ? navOf(t, call.callee) : null;
    const name = calleeName(t, call.callee, nav);
    const contract = call.typeArgs >= 0 || casters.has(name) || LIB_CASTERS.has(name);
    const by = contract ? -1 : x;
    call.args.forEach((a) => r.add(x, argOf(t, a).value, by));
    if (nav && nav.op !== "::") r.add(x, nav.receiver, by);
    if (nav) return;
    // A bare call that may be an extension of a receiver around with a contract: the receivers of the function it stands in.
    if (!contract) {
        r.put("this", { at: x, own: call.callee, call: x, scope: innermostCode(t, x) });
        return;
    }
    // A bare call of a function read with one: the implicit receiver.
    if (casters.has(name)) r.put("this", { at: x, own: call.callee });
};

/** `x === y`: each may be smart cast to the other's type (`==` casts nothing, kotlinc 2.4). */
const recordBinary = (r: Recorder, x: number): void => {
    const { t } = r;
    if (/^[!=]==$/.test(operatorOf(t, x))) {
        r.add(x, child(t, x, "left"));
        r.add(x, child(t, x, "right"));
        return;
    }
    if (!genericRead(t, x)) return;
    // `assertIs<T>(x)` as a statement, which tree-sitter reads as `(assertIs < T) > (x)`: a call with type arguments, its argument and receiver cast.
    const right = child(t, x, "right");
    if (right >= 0) r.add(x, right);
    const left = child(t, child(t, x, "left"), "left");
    const nav = left >= 0 && t.type[left] === "navigation_expression" ? navOf(t, left) : null;
    if (nav) r.add(x, nav.receiver);
};

const isCallee = (t: Flat, x: number): boolean => t.type[t.parent[x]] === "call_expression" && namedChildren(t, t.parent[x])[0] === x;

/** A property read or set calls its accessor, which may have a contract: what it's read on (`x` of `x.isSp`, unless it's a call's callee: the call's own; the receivers around for a bare `isSp`), unless it's proven one without (`castByCall`). */
const recordAccessor = (r: Recorder, x: number): void => {
    const { t, casters } = r;
    const nav = navOf(t, x);
    const call = casters.has(nameOf(t, nav ? nav.name : x)) ? -1 : x;
    if (nav && nav.op !== "::" && !isCallee(t, x)) r.add(x, nav.receiver, call);
    if (!nav && t.type[x] === "identifier" && valueRead(t, x)) r.put("this", { at: x, own: -1, read: call >= 0 ? x : -1 });
};

/** An operator's or an infix function's call: what it's called on and with, as a call's (`x isA T`, `x in box`, `-x`, `for (i in x)`, `val (a, b) = x`). */
const recordOperator = (r: Recorder, x: number): void => {
    const { t, casters } = r;
    const op = opCallOf(t, x);
    if (!op) return;
    const contract = casters.has(op.name) || LIB_CASTERS.has(op.name) || (op.name === "component" && [...casters].some((c) => /^component\d+$/.test(c)));
    const call = contract ? -1 : x;
    r.add(x, op.recv, call);
    op.args.forEach((a) => r.add(x, a, call));
    if (t.type[x] === "range_test") recordSubject(r, x, call);
};

/** What each node type records, before its operator call. */
const RECORDS = lookup<(r: Recorder, x: number) => void>({
    is_expression: recordChecked,
    as_expression: recordChecked,
    assignment: recordChecked,
    type_test: (r, x) => recordSubject(r, x),
    property_declaration: recordAlias,
    call_expression: recordCall,
    binary_expression: recordBinary,
    navigation_expression: recordAccessor,
    identifier: recordAccessor,
});

const spreadOnce = ({ put }: Recorder, out: ReadonlyMap<string, Cast[]>, from: string, to: string): boolean =>
    (out.get(from) ?? []).reduce((added, c) => {
        if (out.get(to)?.some((d) => d.at === c.at)) return added;
        put(to, { at: c.at, own: -1, call: c.call });
        return true;
    }, false);

/** An alias's cast casts what it aliases, and the other way round, from the same place. */
const spreadAliases = (r: Recorder, out: ReadonlyMap<string, Cast[]>): void => {
    const added = r.aliases.flatMap(([a, b]): [string, string][] => [[a, b], [b, a]]).reduce((any, [from, to]) => spreadOnce(r, out, from, to) || any, false);
    if (added) spreadAliases(r, out);
};

/**
 * The values code inside a node checks, casts or assigns, or calls what may have a contract on, keyed by the last name
 * they're read by (`x`, `prop` of `this.obj.prop`, `this`): a smart cast may make such a value more than its declared
 * type wherever it's read after, however it's spelled there. Each cast leaves out the node where what it casts is read
 * before the cast (`x` of `isB(x)`: a call casts once it returns).
 */
export const castsIn = (f: KFile, fn: number, casters: ReadonlySet<string>): Map<string, Cast[]> => {
    const t = f.t;
    const { r, out } = createRecorder(t, casters);
    const end = t.end[fn];
    // hot path: every node of every function; as `subtree(t, fn).forEach`, castsIn over the corpus's Kotlin functions took 3 to 6% longer, either side first.
    for (let x = fn; x < t.count && t.start[x] < end; x++) {
        RECORDS(t.type[x])?.(r, x);
        recordOperator(r, x);
    }
    spreadAliases(r, out);
    return out;
};
