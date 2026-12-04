import { scopeAround, type Members, type RulesFile, type RulesScope } from "../rule-table.ts";
import type { Field } from "../rule-resolution.ts";
import type { Unit } from "../pack.ts";
import { getOrMake, pushTo } from "../../core/maps.ts";
import { firstResult, mapAllOrNull } from "../../core/lists.ts";
import { perKey } from "../../core/memo.ts";
import { range, uniq } from "../../../vendor/es-toolkit.ts";
import type { Files } from "./files.ts";
import { CLASSY, MAX_DEPTH, NONE, unitOfAll, type Val } from "./model.ts";

type TypeLookups = {
    typeKey: (f: RulesFile, typeNode: number, scope: RulesScope, depth: number) => string | null;
    exprVal: (f: RulesFile, e: number, scope: RulesScope, depth: number) => Val;
};

type FieldAt = Field & { f: RulesFile; scope: RulesScope };

/** A class's method resolution order (Python), `complete` when every base is read. */
type Order = { order: string[]; complete: boolean };

/** C3's merge; null when no head can go next. It recurses once per class in the order. */
const merge = (seqs: readonly (readonly string[])[], order: readonly string[]): readonly string[] | null => {
    const live = seqs.filter((q) => q.length > 0);
    if (live.length === 0) return order;
    const head = live.map((q) => q[0]).find((h) => !live.some((q) => q.indexOf(h) > 0));
    if (head === undefined) return null;
    return merge(
        live.map((q) => (q[0] === head ? q.slice(1) : q)),
        [...order, head]
    );
};

/** Python's MRO; the class alone when C3 finds no order. */
const c3 = (key: string, orders: readonly (readonly string[])[], bases: readonly string[]): string[] => [...(merge([...orders, bases], [key]) ?? [key])];

/**
 * A base is null when not read. C3 when every base's order is complete; otherwise only the start is sure: the class,
 * then its one base's order, or its first base alone, which C3 always puts right after it.
 */
const orderOf = (key: string, bases: readonly ({ key: string; order: Order } | null)[]): Order => {
    const complete = bases.filter((b): b is { key: string; order: Order } => b !== null && b.order.complete);
    if (complete.length === bases.length) {
        const order = c3(
            key,
            complete.map((b) => b.order.order),
            complete.map((b) => b.key)
        );
        return { order, complete: order.length > 1 || bases.length === 0 };
    }
    const first = bases[0];
    if (bases.length === 1 && first) return { order: [key, ...first.order.order], complete: false };
    return { order: first ? [key, first.key] : [key], complete: false };
};

/** One key per depth an order can be asked at, for its cache. */
const AT = range(MAX_DEPTH + 1).map((depth) => ({ depth }));

export type TypeMembers = ReturnType<typeof createTypeMembers>;

export const createTypeMembers = ({ files, typing, keyOfTypeUnit }: Files, types: TypeLookups) => {
    const membersByKey = new Map<string, Members>();
    const basesByKey = new Map<string, { f: RulesFile; scope: RulesScope; nodes: number[] }[]>();
    const fieldsByKey = new Map<string, FieldAt[]>();
    /** Python: each class's body, whose bindings are its attributes. */
    const bodyOf = new Map<string, RulesScope>();

    const membersAt = (key: string): Members => getOrMake(membersByKey, key, (): Members => new Map());
    const nestedIn = (f: RulesFile, u: Unit): Unit[] => [...(f.members.get(u.id)?.values() ?? [])].flat();

    const indexType = (f: RulesFile, u: Unit) => {
        if (!CLASSY.has(u.kind)) return;
        const key = keyOfTypeUnit(u);
        const members = membersAt(key);
        if (typing.nests(f.flat, u.node)) nestedIn(f, u).forEach((x) => pushTo(members, x.name, x));
        const scope = scopeAround(f, u.node);
        const bases = f.bases.get(u.id);
        if (bases) pushTo(basesByKey, key, { f, scope, nodes: bases });
        // A field's type is read where it is written: a class body's own names, a generic type's parameters.
        (typing.fields?.(f.flat, u.node) ?? []).forEach((fd) => pushTo(fieldsByKey, key, { f, scope: fd.typeNode >= 0 ? scopeAround(f, fd.typeNode) : scope, ...fd }));
        const body = f.scopeOfNode.get(u.node);
        if (typing.members === "class-body" && body) bodyOf.set(key, body);
    };

    /** A Go method lends its owner type itself; an impl block, its methods. */
    const lentBy = (f: RulesFile, u: Unit): Unit[] => {
        if (u.kind === "function" || u.kind === "method") return [u];
        return CLASSY.has(u.kind) ? nestedIn(f, u) : [];
    };

    const indexOwned = (f: RulesFile, u: Unit, owner: number) => {
        if (typing.ownsMembers?.(f.flat, u.node) === false) return;
        const key = types.typeKey(f, owner, scopeAround(f, u.node), 0);
        if (!key) return;
        lentBy(f, u).forEach((x) => pushTo(membersAt(key), x.name, x));
    };

    /** Run once, after `types` can answer and before any member is asked for: a read made while indexing sees only the members indexed so far. */
    const index = () =>
        files.forEach((f) =>
            f.units.forEach((u) => {
                const owner = typing.ownerType?.(f.flat, u.node) ?? -1;
                if (owner >= 0) indexOwned(f, u, owner);
                else indexType(f, u);
            })
        );

    /** A type of this key is declared, or implemented (`impl T`), in the files read. */
    const declares = (key: string | null): key is string => key !== null && membersByKey.has(key);

    /**
     * Python: the first class in its order whose body binds it, from `skip` on, while the order is sure. Elsewhere:
     * declared on the type. A Go struct's embedded types lend it methods, but a method of its own in a package file not
     * read would win, so none is taken from them.
     */
    const memberOf = (key: string, name: string, depth: number, skip = 0): Val => {
        if (depth > MAX_DEPTH) return NONE("too deep");
        if (bodyOf.has(key)) {
            const { order, complete } = linearize(key, depth + 1);
            return firstResult(order.slice(skip), (k) => bodyAttr(k, name)) ?? NONE(complete ? "no member" : "base not resolved");
        }
        const own = membersByKey.get(key)?.get(name);
        if (own && own.length > 0) return own.length > 1 ? NONE("overloaded") : { kind: "unit", unit: own[0] };
        return NONE(membersByKey.has(key) ? "no member" : "type not read");
    };

    /** Undefined when the class's own body binds nothing. */
    const bodyAttr = (key: string, name: string): Val | undefined => {
        const bs = bodyOf.get(key)?.names.get(name);
        if (!bs || bs.length === 0) return undefined;
        const unit = unitOfAll(bs);
        return unit ? { kind: "unit", unit } : NONE("class attribute");
    };

    /**
     * A chain of bases is followed to MAX_DEPTH, so an order asked deeper may be cut shorter: each depth keeps its own.
     * A class asked while its own order is being made is in a cycle of bases: unsure.
     */
    const orderAt = perKey<{ depth: number }, string, Order | null>(null, ({ depth }, key) => {
        const keys = (basesByKey.get(key) ?? []).flatMap((b) => b.nodes.map((n) => types.typeKey(b.f, n, b.scope, depth + 1)));
        return orderOf(
            key,
            keys.map((k) => (k && bodyOf.has(k) ? { key: k, order: linearize(k, depth + 1) } : null))
        );
    });

    const linearize = (key: string, depth: number): Order => (depth > MAX_DEPTH ? null : orderAt(AT[depth], key)) ?? { order: [key], complete: false };

    const fieldsOf = (key: string): FieldAt[] => (bodyOf.has(key) ? linearize(key, 0).order : [key]).flatMap((k) => fieldsByKey.get(k) ?? []);

    /** An attribute a method sets on `self` hides the class's own on an instance. */
    const setOnSelf = (key: string, name: string): boolean => bodyOf.has(key) && fieldsOf(key).some((x) => x.onSelf && x.name === name);

    /** A type written in a class body wins over what methods set. */
    const fieldVal = (key: string, name: string, depth: number): Val => {
        const all = fieldsOf(key).filter((x) => x.name === name);
        const declared = all.filter((x) => !x.onSelf && x.typeNode >= 0);
        const fs = declared.length > 0 ? declared : all;
        if (fs.length === 0) return NONE("no field");
        const keys = mapAllOrNull(fs, (fd) => {
            const v = fieldTypeVal(fd, depth);
            return v.kind === "instance" ? v.key : null;
        });
        if (!keys) return NONE("field not typed");
        const distinct = uniq(keys);
        return distinct.length === 1 ? { kind: "instance", key: distinct[0] } : NONE("field typed twice");
    };

    const fieldTypeVal = (fd: FieldAt, depth: number): Val => {
        if (fd.typeNode >= 0) {
            const key = types.typeKey(fd.f, fd.typeNode, fd.scope, depth + 1);
            return key ? { kind: "instance", key } : NONE("field type");
        }
        return fd.init >= 0 ? types.exprVal(fd.f, fd.init, fd.scope, depth + 1) : NONE("field type");
    };

    return { index, memberOf, fieldVal, declares, setOnSelf };
};
