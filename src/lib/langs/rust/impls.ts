import { scopeAround, scopesOut, type RulesFile, type RulesScope } from "../../engine/rule-table.ts";
import { isNotNil } from "../../../vendor/es-toolkit.ts";
import { child, children, isComment, namedChildren, textOf, type Flat } from "../../engine/syntax.ts";
import { selfClass } from "./nodes.ts";

const inherentImpl = (t: Flat, fn: number): number => {
    const list = t.parent[fn];
    const impl = list >= 0 && t.type[list] === "declaration_list" ? t.parent[list] : -1;
    return impl >= 0 && t.type[impl] === "impl_item" && child(t, impl, "trait") < 0 ? impl : -1;
};

const typeArgs = (t: Flat, type: number): number[] =>
    t.type[type] === "generic_type" ? namedChildren(t, child(t, type, "type_arguments")).filter((c) => t.type[c] !== "lifetime") : [];

const ownParams = (t: Flat, impl: number): Set<string> =>
    new Set(namedChildren(t, child(t, impl, "type_parameters")).flatMap((p) => (t.type[p] === "type_parameter" || t.type[p] === "const_parameter" ? [textOf(t, child(t, p, "name"))] : [])));

/** Whether an impl is for every instance of its type: each argument is one of its own parameters, each once (`impl<T> Foo<T>`). */
const forEvery = (t: Flat, impl: number): boolean => {
    const own = ownParams(t, impl);
    return typeArgs(t, child(t, impl, "type")).every((a) => t.type[a] === "type_identifier" && own.delete(textOf(t, a)));
};

/** Lifetimes, their commas and comments left out, so `Foo<'a, X>` and `Foo<'_, X>` read alike. */
const typeParts = (t: Flat, n: number): number[] =>
    children(t, n).filter((c, i, all) => t.type[c] !== "lifetime" && !(t.type[c] === "," && i > 0 && t.type[all[i - 1]] === "lifetime") && !isComment(t, c));

const typeText = (t: Flat, n: number): string => (t.first[n] < 0 ? textOf(t, n) : typeParts(t, n).map((c) => typeText(t, c)).join(" "));

type Slot = { f: RulesFile; n: number };

/** `bound`: the type each own parameter of the impl stands for; `names`: the receiver's names, whose meanings `lendsTo` compares. */
type Cover = { bound: ReadonlyMap<string, string>; names: readonly Slot[] };

/**
 * Whether an impl's type argument covers a receiver's, null if not: an own parameter of the impl stands for any type,
 * the same one where it repeats; anything else is written alike.
 */
const covers = (mt: Flat, p: number, r: Slot, own: ReadonlySet<string>, found: Cover): Cover | null => {
    const rt = r.f.flat;
    if (mt.type[p] === "type_identifier" && own.has(textOf(mt, p))) return bound(found, textOf(mt, p), typeText(rt, r.n));
    if (mt.type[p] !== rt.type[r.n]) return null;
    const ps = typeParts(mt, p);
    const rs = typeParts(rt, r.n);
    if (ps.length > 0) return ps.length === rs.length ? coversAll(mt, ps, rs.map((n) => ({ f: r.f, n })), own, found) : null;
    if (rs.length > 0 || textOf(mt, p) !== textOf(rt, r.n)) return null;
    return /^[A-Za-z_]\w*$/.test(textOf(mt, p)) ? { ...found, names: [...found.names, r] } : found;
};

const bound = (found: Cover, param: string, text: string): Cover | null => {
    const was = found.bound.get(param);
    if (was === undefined) return { ...found, bound: new Map([...found.bound, [param, text]]) };
    return was === text ? found : null;
};

const coversAll = (mt: Flat, ps: readonly number[], slots: readonly Slot[], own: ReadonlySet<string>, found: Cover): Cover | null =>
    ps.reduce<Cover | null>((done, p, i) => done && covers(mt, p, slots[i], own, done), found);

/**
 * A slot for each type or const parameter of the struct, enum or union an impl's type names, where the impl's module
 * declares it; null where there is no default or it names another parameter (`V = T`).
 */
const defaultsOf = (f: RulesFile, type: number): (Slot | null)[] => {
    const t = f.flat;
    const name = t.type[type] === "generic_type" ? child(t, type, "type") : type;
    if (name < 0 || t.type[name] !== "type_identifier") return [];
    const bs = scopesOut(scopeAround(f, type))
        .find((s) => s.names.has(textOf(t, name)) || s.kind === "module")
        ?.names.get(textOf(t, name));
    const decl = bs && bs.length === 1 && bs[0].unit ? bs[0].unit.node : -1;
    if (decl < 0 || !(t.type[decl] === "struct_item" || t.type[decl] === "enum_item" || t.type[decl] === "union_item")) return [];
    const params = namedChildren(t, child(t, decl, "type_parameters")).filter((p) => t.type[p] === "type_parameter" || t.type[p] === "const_parameter");
    const names = new Set(params.map((p) => textOf(t, child(t, p, "name"))));
    return params.map((p) => {
        const d = child(t, p, t.type[p] === "type_parameter" ? "default_type" : "value");
        return d >= 0 && !typeText(t, d).split(" ").some((x) => names.has(x)) ? { f, n: d } : null;
    });
};

/** The module scope whose declarations names written at a node mean, or null when a scope between binds one of them (a parameter, a local `use`). */
const meaningAt = (f: RulesFile, n: number, names: readonly string[]): RulesScope | null => {
    const s = scopesOut(scopeAround(f, n)).find((x) => x.kind === "module" || names.some((name) => x.names.has(name)));
    return s?.kind === "module" ? s : null;
};

/** In a macro's tokens `self` and `Self` are identifiers. */
const isSelf = (t: Flat, n: number) => t.type[n] === "self" || ((t.type[n] === "identifier" || t.type[n] === "type_identifier") && (textOf(t, n) === "self" || textOf(t, n) === "Self"));

const pointee = (t: Flat, x: number): number => (x >= 0 && (t.type[x] === "reference_type" || t.type[x] === "pointer_type") ? pointee(t, child(t, x, "type")) : x);

const selfType = (t: Flat, n: number): number => {
    const impl = selfClass(t, n);
    return impl >= 0 && t.type[impl] === "impl_item" ? pointee(t, child(t, impl, "type")) : -1;
};

/** The receiver's type: its impl's for `self` and `Self` (`impl Trait for &Foo<X>` too), else the one its binding declares; -1 when none is written. */
const writtenType = (t: Flat, receiver: number, declared: number): number => {
    const written = pointee(t, receiver >= 0 && isSelf(t, receiver) ? receiver : declared);
    const x = written >= 0 && isSelf(t, written) ? selfType(t, written) : written;
    return x >= 0 && (t.type[x] === "generic_type" || t.type[x] === "type_identifier" || t.type[x] === "scoped_type_identifier") ? x : -1;
};

/**
 * Whether an inherent impl lends a method to a receiver. An impl for every instance of its type (`impl<T> Foo<T>`)
 * lends it to a receiver whose type isn't written, or is written with no more arguments than the impl's (one it leaves
 * out is the type's default). An impl for some instances only (`impl Packed<FlowElem>`) lends it to `self` and `Self`
 * inside it, and to a receiver whose written type it covers, defaults filled in, each name meaning the same declaration
 * as in the impl: a `Packed<ParElem>` gets nothing from `impl Packed<FlowElem>`. `declared` is the type the receiver's
 * binding writes, or -1.
 */
export const lendsTo = (call: RulesFile, receiver: number, declared: number, method: RulesFile, unitNode: number): boolean => {
    const mt = method.flat;
    const impl = inherentImpl(mt, unitNode);
    if (impl < 0) return true;
    const type = writtenType(call.flat, receiver, declared);
    const args: Slot[] = type >= 0 ? typeArgs(call.flat, type).map((n) => ({ f: call, n })) : [];
    const own = child(mt, impl, "type");
    const want = typeArgs(mt, own);
    if (forEvery(mt, impl)) return args.length <= want.length;
    if (type < 0) return false;
    if (call === method && type === own) return true;
    // An argument left out is the type's default; one with none leaves the slots short.
    const defaults = args.length < want.length ? defaultsOf(method, own).slice(args.length, want.length) : [];
    const slots = [...args, ...defaults.filter(isNotNil)];
    const cover = slots.length === want.length ? coversAll(mt, want, slots, ownParams(mt, impl), { bound: new Map(), names: [] }) : null;
    if (!cover) return false;
    const { names } = cover;
    const meaning = meaningAt(method, own, names.map((x) => textOf(x.f.flat, x.n)));
    return meaning !== null && meaningAt(call, type, []) === meaning && names.every((x) => meaningAt(x.f, x.n, [textOf(x.f.flat, x.n)]) === meaning);
};
