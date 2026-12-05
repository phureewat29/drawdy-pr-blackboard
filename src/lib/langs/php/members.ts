import { uniqBy } from "../../../vendor/es-toolkit.ts";
import { mapAllOrNull } from "../../core/lists.ts";
import type { Unit } from "../../engine/pack.ts";
import type { Classes, Scope } from "./classes.ts";
import type { PClass, PFile } from "./files.ts";
import { functionAround } from "./nodes.ts";
import type { ClassDecl, Member } from "./outline.ts";

/** A member found on a class: where it is written (`owner`, a trait's for a trait's member) and the class that has it (`host`). */
export type Found = { m: Member; owner: PClass; host: PClass };

/** "none" when every class-like searched is read and none has it; null when it can't be told. */
type Look = Found | "none" | null;

/** A class-like's own member of a name: undefined when it has none, null when two declare it. */
type Own = (d: ClassDecl) => Member | null | undefined;

const MAX_DEPTH = 24;

export const unitOf = (r: Found): Unit | undefined => r.owner.file.f.unitByNode.get(r.m.node);

const ownLook = (m: Member | null, c: PClass): Found | null => m && { m, owner: c, host: c };

const oneOf = (looks: Look[]): Look => {
    if (looks.includes(null)) return null;
    const found = uniqBy(looks.filter((l): l is Found => l !== "none" && l !== null), (l) => l.m);
    return found.length > 1 ? null : (found[0] ?? "none");
};

export const createMembers = ({ classAt, parentOf, scopeOf }: Classes, privates: ReadonlySet<string>) => {
    /** A member a class's traits give it: one trait's concrete one, else an abstract one; null for a name an adaptation writes. */
    const fromTraits = (c: PClass, own: Own, key: string, depth: number): Look => {
        if (c.d.traits.length === 0) return "none";
        if (c.d.adapted.has(key) || depth > MAX_DEPTH) return null;
        const looks = mapAllOrNull(c.d.traits, (n): Look => {
            const tr = classAt(c.file, n);
            if (tr?.d.kind !== "trait") return null;
            const m = own(tr.d);
            return m === undefined ? fromTraits(tr, own, key, depth + 1) : ownLook(m, tr);
        });
        if (!looks) return null;
        const found = looks.filter((r): r is Found => r !== "none").map((r) => ({ ...r, host: c }));
        const concrete = found.filter((f) => !f.m.isAbstract);
        return concrete.length > 1 ? null : (concrete[0] ?? found[0] ?? "none");
    };

    /** A member through a class, its traits, then its parents, a trait's abstract method giving way to an inherited one. */
    const inClasses = (c: PClass, own: Own, key: string, depth = 0): Look => {
        const m = own(c.d);
        if (m !== undefined || depth > MAX_DEPTH) return m ? ownLook(m, c) : null;
        const t = fromTraits(c, own, key, depth);
        if (t === null || (t !== "none" && !t.m.isAbstract)) return t;
        const p = parentOf(c);
        const up = p === undefined ? "none" : p && inClasses(p, own, key, depth + 1);
        return up === "none" ? t : up;
    };

    const inInterface = (i: PClass | null, key: string, depth: number): Look => {
        if (i?.d.kind !== "interface" || depth > MAX_DEPTH) return null;
        const m = i.d.methods.get(key);
        return m === undefined ? oneOf(i.d.interfaces.map((n) => inInterface(classAt(i.file, n), key, depth + 1))) : ownLook(m, i);
    };

    const interfaceLooks = (k: PClass | null | undefined, key: string): Look[] => (k ? [...k.d.interfaces.map((n) => inInterface(classAt(k.file, n), key, 0)), ...interfaceLooks(parentOf(k), key)] : []);

    /** Stops at the first match: asking for a parent wants its file. */
    const someAbove = (c: PClass, test: (k: PClass) => boolean, depth = 0): boolean => {
        const p = parentOf(c);
        return !!p && depth < MAX_DEPTH && (test(p) || someAbove(p, test, depth + 1));
    };

    /** True also when a class on the way isn't known (null) or the line runs past MAX_DEPTH. */
    const mayBeBelow = (k: PClass | null | undefined, ancestor: PClass, depth = 0): boolean => k !== undefined && (!k || k === ancestor || depth > MAX_DEPTH || mayBeBelow(parentOf(k), ancestor, depth + 1));

    /** By lowercase name. An enum's `cases`, `from` and `tryFrom` are PHP's own whatever an interface declares; a trait's abstract method isn't known. */
    const methodOf = (c: PClass, key: string): Found | null => {
        if (c.d.kind === "enum" && /^(cases|from|tryfrom)$/.test(key)) return null;
        const iface = c.d.kind === "interface";
        const own = iface ? inInterface(c, key, 0) : inClasses(c, (d) => d.methods.get(key), key);
        const r = own === "none" && !iface ? oneOf(interfaceLooks(c, key)) : own;
        return r && r !== "none" && !(r.owner.d.kind === "trait" && r.m.isAbstract) ? r : null;
    };

    const visible = (r: Found, scope: Scope): boolean => {
        if (r.m.vis === "public") return true;
        if (!scope || scope === "?") return false;
        if (scope === r.host) return true;
        return r.m.vis === "protected" && someAbove(scope, (k) => k === r.host);
    };

    const derives = (a: PClass, b: PClass, depth = 0): boolean =>
        a === b ||
        (depth < MAX_DEPTH &&
            [...a.d.parents, ...a.d.interfaces].some((n) => {
                const p = classAt(a.file, n);
                return !!p && derives(p, b, depth + 1);
            }));

    const privateOf = (c: PClass, key: string): Look => {
        const m = c.d.methods.get(key);
        const r = m === undefined ? fromTraits(c, (d) => d.methods.get(key), key, 0) : ownLook(m, c);
        return r && r !== "none" && r.m.vis !== "private" ? "none" : r;
    };

    /**
     * Whether `$x->m()` may run the calling class's private m instead of the method found: PHP calls it for an object
     * of a class below the caller (`$leaf->key()` in Node runs Node's private key, whatever Leaf declares), an
     * interface's object maybe one. A closure, a trait or a file's code may run as any class, so a private m in a file
     * read, or in a class above the receiver's, may be it.
     */
    const hides = (pf: PFile, call: number, receiver: PClass, key: string, r: Found): boolean => {
        const scope = scopeOf(pf, call);
        if (scope === "?" || functionAround(pf.t, call) < 0) return (receiver.d.kind === "class" && someAbove(receiver, (k) => privateOf(k, key) !== "none")) || privates.has(key);
        if (!scope) return false;
        const own = privateOf(scope, key);
        if (own === "none" || own?.m === r.m) return false;
        return receiver.d.kind === "interface" || mayBeBelow(receiver, scope);
    };

    /** The constructor `new C` runs: its own or an inherited `__construct`, the class itself when none has one; null when it can't be told or C can't be made. */
    const constructorOf = (c: PClass, scope: Scope): Found | PClass | null => {
        if (c.d.kind !== "class" || c.d.isAbstract) return null;
        const r = inClasses(c, (d) => d.methods.get("__construct"), "__construct");
        if (r === "none") return c;
        return r && visible(r, scope) ? r : null;
    };

    /** Declared and visible, so `__get` never serves it. */
    const propertyOf = (c: PClass, name: string, scope: Scope): Found | null => {
        const r = inClasses(c, (d) => d.props.get(name), `$${name}`);
        return !r || r === "none" || r.m.isStatic || !visible(r, scope) ? null : r;
    };

    return { methodOf, visible, derives, hides, constructorOf, propertyOf };
};
