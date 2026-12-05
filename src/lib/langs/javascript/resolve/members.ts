import { uniq } from "../../../../vendor/es-toolkit.ts";
import { firstResult } from "../../../core/lists.ts";
import { getOrMake } from "../../../core/maps.ts";
import { textOf } from "../../../engine/syntax.ts";
import type { Unit } from "../../../engine/pack.ts";
import { scopeAt, type FileFacts, type Member, type Shape } from "../facts/file-facts.ts";
import { fieldDocType, memberDocType } from "../facts/jsdoc.ts";
import { bindingOf, VALUE } from "../facts/bindings.ts";
import type { Access, Context, MemberHit } from "./context.ts";
import { asSide, external, hasSides, merge, NONE, shaped, unknown, type Side, type Val } from "./values.ts";

/** The members of a name each access names: a read the getter, a write the setter, an update both, a delete neither. */
const USES: Record<Access, (m: Member) => boolean> = {
    read: (m) => m.kind !== "set",
    write: (m) => m.kind !== "get",
    update: () => true,
    delete: (m) => m.kind !== "get" && m.kind !== "set",
};

const NOT_FOUND: MemberHit = { units: [], next: NONE, found: "no" };

/** The bases, `Object.assign` sources and union members one lookup follows before the member reads as unknown: the guard against a class that extends itself through others. */
const MAX_MEMBER_DEPTH = 8;

type Finding = { units: readonly Unit[]; nexts: readonly Val[]; found: boolean; open: boolean; why: string };
const NOTHING: Finding = { units: [], nexts: [], found: false, open: false, why: "" };

const combine = (findings: readonly Finding[]): Finding => ({
    units: findings.flatMap((x) => x.units),
    nexts: findings.flatMap((x) => x.nexts),
    found: findings.some((x) => x.found),
    open: findings.some((x) => x.open),
    why: findings.find((x) => x.why)?.why ?? "",
});

type Ask = { name: string; access: Access; depth: number; own: boolean; protoOnly: boolean };

const ALIASES: ReadonlySet<Member["kind"]> = new Set(["proto", "pair", "shorthand", "this", "field"]);

/** A shape's members on one side, with what module-level assignments give a class or constructor function. */
const sideMembers = (s: Shape, side: Side, f: FileFacts): Member[] => {
    if (!hasSides(s)) return s.members;
    const isStatic = side === "static";
    const assigned = f.assignments
        .filter((a) => a.owner === s.name && a.proto !== isStatic)
        .flatMap((a): Member[] => (a.name === "*" ? (f.shapes.get(a.value)?.members ?? []) : [{ name: a.name, static: isStatic, kind: "proto", ...(a.unit ? { unit: a.unit } : {}), value: a.value, typeNode: -1 }]));
    return [...s.members.filter((m) => m.static === isStatic), ...assigned];
};

/** Whether a member is an object's own enumerable property: any of a literal's; a class's or constructor's fields and `this.x`, statics assigned or declared as fields; not its prototype's methods and accessors. */
const ownMember = (s: Shape, side: Side, m: Member): boolean =>
    !hasSides(s) || (side === "instance" ? m.kind === "field" || m.kind === "this" || m.kind === "param" : m.kind === "field" || m.kind === "proto");

const memberDoc = (f: FileFacts, m: Member): { type: string; at: number } | null => {
    if (!f.docTypes || m.kind === "shorthand") return null;
    const at = m.value >= 0 ? m.value : m.decl;
    if (at === undefined) return null;
    const type = m.value >= 0 ? memberDocType(f.flat, at) : fieldDocType(f.flat, at);
    return type === null ? null : { type, at };
};

export const createMembers = ({ exportVal, bindingVal, evalExpr, typeVal, docTypeVal }: Context) => {
    const memberCache = new Map<Shape, Map<Side, Member[]>>();
    const membersOf = (s: Shape, side: Side, f: FileFacts): Member[] => getOrMake(getOrMake(memberCache, s, () => new Map()), side, () => sideMembers(s, side, f));

    // A write defines the member, so it never follows an alias to what the member held. A member set only on some
    // paths (`if (x) this.emit = f`) beside one always set names only the one always set.
    const memberOf = (v: Val, name: string, access: Access = "read"): MemberHit => memberIn(v, name, access, 0, false);

    /** `own`: only an own enumerable property counts (`ownMember`), as for an `Object.assign` source after the target. */
    const memberIn = (v: Val, name: string, access: Access, depth: number, own: boolean): MemberHit => {
        if (depth > MAX_MEMBER_DEPTH) return { units: [], next: unknown("deep inheritance"), found: "unknown", why: "deep inheritance" };
        if (v.assigned) return assignedMember(v.assigned, name, access, depth);
        if (v.union) return unionMember(v.union, name, access, depth, own);
        const exported = v.module ? moduleMember(v, v.module, name) : undefined;
        if (exported) return exported;
        if (v.shapes.length > 0) return shapesMember(v, { name, access, depth, own, protoOnly: v.protoOnly === true });
        if (v.external) return { units: [], next: external(v.external), found: "no" };
        if (v.unknown) return { units: [], next: unknown(`member of ${v.unknown}`), found: "unknown", why: v.unknown };
        return NOT_FOUND;
    };

    /**
     * `Object.assign`'s result: the last argument that has the member; one that may (unknown, a spread) hides the earlier ones.
     * A source after the target lends only its own members, as `Object.assign` copies own properties; one from a package may lend any.
     */
    const assignedMember = (assigned: readonly Val[], name: string, access: Access, depth: number): MemberHit =>
        firstResult([...assigned.entries()].reverse(), ([i, source]): MemberHit | undefined => {
            if (i > 0 && source.external) return { units: [], next: unknown("a package's value"), found: "unknown", why: "a package's value" };
            const hit = memberIn(source, name, access, depth + 1, i > 0);
            return hit.found !== "no" ? hit : undefined;
        }) ?? NOT_FOUND;

    /** A union type's member is the one declaration all its types name; TypeScript narrows the type where the reader can't see. */
    const unionMember = (union: readonly Val[], name: string, access: Access, depth: number, own: boolean): MemberHit => {
        const hits = union.map((u) => memberIn(u, name, access, depth + 1, own));
        const one = hits[0].units.length === 1 ? hits[0].units[0] : undefined;
        if (one && hits.every((h) => h.found === "yes" && h.units.length === 1 && h.units[0] === one)) return { units: [one], next: merge(...hits.map((h) => h.next)), found: "yes" };
        return { units: [], next: unknown("member of a union type"), found: "unknown", why: "a union type" };
    };

    /** A module's named export; not one, the default export's members (undefined) when require() handed it back. */
    const moduleMember = (v: Val, module: string, name: string): MemberHit | undefined => {
        const e = exportVal(module, name);
        if (e) return { units: e.units, next: e, found: e.unknown && e.units.length === 0 ? "unknown" : "yes", ...(e.unknown ? { why: e.unknown } : {}) };
        return v.shapes.length === 0 ? NOT_FOUND : undefined;
    };

    const shapesMember = (v: Val, ask: Ask): MemberHit => {
        const { units, nexts, found, open, why } = combine(v.shapes.map((s) => shapeFinding(ask, s)));
        // A branch of a merged value unknown or a package's may hold the member too: no one target is proven.
        if (found && v.uncertain) return { units: [], next: unknown(v.uncertain), found: "unknown", why: v.uncertain };
        if (found) return { units: uniq(units), next: merge(...nexts), found: "yes" };
        if (open || v.unknown) return { units: [], next: unknown(why || "open object"), found: "unknown", why: why || v.unknown || "open object" };
        return NOT_FOUND;
    };

    const shapeFinding = (ask: Ask, { shape, side, file }: Val["shapes"][number]): Finding => {
        if (ask.name === "prototype" && side === "static" && hasSides(shape)) return { ...NOTHING, nexts: [shaped(shape, "instance", file)], found: true };
        const hits = membersOf(shape, side, file).filter((m) => m.name === ask.name && !(ask.protoOnly && m.kind === "this") && (!ask.own || ownMember(shape, side, m)));
        if (hits.length > 0) return memberFinding(ask.access, file, hits);
        const inherited = combine(shape.heritage.map((h) => baseFinding(ask, shape.kind === "interface" ? typeVal(file, h) : asSide(evalExpr(file, h), side))));
        return shape.open ? { ...inherited, open: true } : inherited;
    };

    const memberFinding = (access: Access, file: FileFacts, hits: readonly Member[]): Finding => {
        const always = hits.some((m) => !m.conditional);
        const used = hits.filter(USES[access]);
        // A field declared with a type (`x: T`, or a JSDoc `@type` on `x;`) is what its type says, whatever is assigned to it, as TypeScript reads it.
        const declared = used.filter((m) => m.kind === "field" && (m.typeNode >= 0 || (file.docTypes && m.decl !== undefined && fieldDocType(file.flat, m.decl) !== null)));
        const valued = (declared.length > 0 ? declared : used).map((m) => ({ m, value: memberValue(file, m) }));
        return {
            ...NOTHING,
            found: true,
            nexts: valued.map(({ m, value }) => (m.unit && m.kind !== "get" && m.kind !== "set" ? { ...value, units: [m.unit] } : value)),
            units: valued.flatMap(({ m, value }) => (m.conditional && always ? [] : namedBy(access, m, value))),
        };
    };

    /** A member's own unit; else, read, an alias (`P.on = P.addListener`, `proto.emit = emitFn`) names what it points at. */
    const namedBy = (access: Access, m: Member, value: Val): Unit[] => {
        if (m.unit) return [m.unit];
        return access === "read" && ALIASES.has(m.kind) ? value.units.filter((u) => u.kind === "function" || u.kind === "method") : [];
    };

    const baseFinding = (ask: Ask, base: Val): Finding => {
        // A base from a package or a built-in holds no declaration here; an unknown one may hold the member.
        if (base.shapes.length === 0 && (base.unknown || base.external)) return { ...NOTHING, open: !base.external, why: `inherits from ${base.external ?? base.unknown}` };
        const r = memberIn(base, ask.name, ask.access, ask.depth + 1, ask.own);
        if (r.found === "yes") return { ...NOTHING, found: true, units: r.units, nexts: [r.next] };
        return r.found === "unknown" ? { ...NOTHING, open: true, why: r.why ?? "inherited" } : NOTHING;
    };

    const memberValue = (f: FileFacts, m: Member): Val => {
        // A method names itself. A read of an accessor is what the getter returns, never the getter: unknown without return types.
        if (m.kind === "get" || m.kind === "set") return unknown("what a getter returns");
        if (m.kind === "method" || m.kind === "signature") return m.unit ? { units: [m.unit], shapes: [] } : NONE;
        if (m.typeNode >= 0) return typeVal(f, m.typeNode);
        const doc = memberDoc(f, m);
        if (doc) return docTypeVal(f, doc.type, doc.at);
        // A field declared without a value holds nothing until it's assigned: its assignments say what it holds.
        if (m.kind === "field" && m.value < 0) return NONE;
        if (m.kind === "shorthand") {
            const b = bindingOf(scopeAt(f, m.value), textOf(f.flat, m.value), VALUE);
            return b ? bindingVal(f, b) : unknown("shorthand");
        }
        return m.value >= 0 ? evalExpr(f, m.value) : unknown("member without value");
    };

    return { memberOf };
};
