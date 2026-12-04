import { getOrThrow, groupToMap, pushTo } from "../core/maps.ts";
import type { Facts, RefKind, Unit, UnitKind } from "./pack.ts";
import { children, eachNode, isComment, lineOf, textOf, type Flat } from "./syntax.ts";
import { dropRightWhile } from "../../vendor/es-toolkit.ts";

type ScopeKind = "module" | "function" | "class" | "block";

export type RulesScope = {
    id: number;
    node: number;
    kind: ScopeKind;
    parent: RulesScope | null;
    names: Map<string, RulesBinding[]>;
};

type BindingKind = "def" | "type" | "param" | "local" | "import" | "global" | "nonlocal" | "self" | "selfclass";

export type RulesBinding = {
    name: string;
    /** The name token. */
    node: number;
    kind: BindingKind;
    scope: RulesScope;
    unit?: Unit;
    import?: RulesImport;
    /** An annotation, a parameter's or a receiver's type. Here and in `init`, -1 is none. */
    typeNode: number;
    init: number;
    /** Which result of the call `init` is: `x, err := f()` binds x to result 0. */
    initResult?: number;
    /** Where the name starts to be seen in its scope: a Go or Rust local, after its statement. Absent, the whole scope sees it. */
    from?: number;
};

export type RulesImport = {
    /** The name it binds in the file; "" for a star import, which binds nothing it names. */
    local: string;
    /** The module as written: `a.b`, `github.com/x/y`, `crate::a::b`. */
    spec: string;
    /** Python's leading dots; 0 elsewhere. */
    level: number;
    /** The name taken from the module, null when the module itself is bound, "*" for a star import. */
    name: string | null;
    /** The imported name's token, or -1. */
    node: number;
    /** The token that binds `local`, or -1. */
    bind: number;
    stmt: number;
    /** `local` is guessed from the path (Go, with no name written): it binds only where the module's own name is `local`. */
    implicit?: true;
    /** The file may have changed where modules come from before it runs (Python's `sys.path`): it names nothing. */
    unproven?: true;
};

type SiteRef = Extract<RefKind, "call" | "value" | "type" | "import">;

export type RulesSite = {
    node: number;
    start: number;
    line: number;
    name: string;
    /** Bare `f`, member `x.f` (the receiver is x), or path `a::f` (the receiver is a). */
    shape: "bare" | "member" | "path";
    receiver: number;
    ref: SiteRef;
    scope: RulesScope;
};

export type Members = Map<string, Unit[]>;

export type Role =
    | { kind: "decl" }
    | { kind: "skip" }
    | { kind: "bare"; expr: number }
    | { kind: "member"; receiver: number; expr: number }
    | { kind: "path"; receiver: number; expr: number };

/** What a binding carries beside its token: `to` lifts it to the function or the module around, `unitNode` is the declaration it names, `name` stands in for the token's text. */
type EmitOptions = { to?: "function" | "module"; typeNode?: number; init?: number; initResult?: number; import?: RulesImport; unitNode?: number; name?: string; from?: number };

export type Emit = (nameNode: number, kind: BindingKind, opts?: EmitOptions) => void;

export type FoundUnit = {
    kind: UnitKind;
    nameNode: number;
    outer: number;
    /** Where it ends, when its node runs on past it: an indented block that holds the blank lines and comments after it. Absent, where its node ends. */
    end?: number;
    /** Where the comments attached above it start, when the tree doesn't hold them beside it. Absent, its sibling comments'. */
    doc?: number;
};

export type RuleTable = {
    unit: (t: Flat, capture: string, node: number) => FoundUnit | null;
    /** Units the tags don't define: Rust's impl blocks. */
    extraUnits?: (t: Flat) => (FoundUnit & { node: number })[];
    /** Whether a definition joins the one of the same name right before it, as one unit: Python's `@overload` signatures, a property's setter. */
    continues?: (t: Flat, previous: number, node: number) => boolean;
    cardName: (t: Flat, u: Unit, parent: Unit | undefined) => string;
    scope: (t: Flat, n: number) => ScopeKind | null;
    /** Whether a node is read in the scope around the one it sits in: Python's default values and annotations, before the function runs. */
    outside?: (t: Flat, n: number) => boolean;
    /** The names a node binds. Called once per node, in tree order. */
    binds: (t: Flat, n: number, emit: Emit) => void;
    identifiers: ReadonlySet<string>;
    role: (t: Flat, n: number) => Role;
    isCallee: (t: Flat, expr: number) => boolean;
    isType: (t: Flat, n: number) => boolean;
    imports: (t: Flat) => RulesImport[];
    /** The base type expressions of a class-like unit that holds members by nesting, or null when the unit is no such declaration. */
    classOf?: (t: Flat, unitNode: number) => { bases: number[] } | null;
};

export type RulesFile = {
    kind: "rules";
    path: string;
    rules: RuleTable;
    flat: Flat;
    /** In order of where they start. */
    units: Unit[];
    /** By unit id. */
    cardNames: Map<string, string>;
    module: RulesScope;
    /** By scope id. */
    scopes: RulesScope[];
    scopeOfNode: Map<number, RulesScope>;
    /** The innermost scope around each node, by scope id; a node that opens a scope has its own. */
    enclosing: Int32Array;
    sites: RulesSite[];
    imports: RulesImport[];
    importScope: Map<RulesImport, RulesScope>;
    /** By unit id. */
    members: Map<string, Members>;
    /** By unit id. */
    bases: Map<string, number[]>;
    /** The unit each declaration node stands for: a joined definition's nodes all give its unit. */
    unitByNode: Map<number, Unit>;
};

export const isRulesFile = (f: Facts): f is RulesFile => f.kind === "rules";

/** For a node that opens a scope, the one around it. */
const outerScope = (scopes: readonly RulesScope[], enclosing: Int32Array, n: number): RulesScope => {
    const s = scopes[enclosing[n]];
    return s.node === n && s.parent ? s.parent : s;
};

export const scopeAround = (f: RulesFile, n: number): RulesScope => outerScope(f.scopes, f.enclosing, n);

/** A node that opens a scope gets its own. */
export const scopeAt = (f: RulesFile, n: number): RulesScope => f.scopes[f.enclosing[n]];

/** A scope and each one around it, innermost first. */
export const scopesOut = (s: RulesScope | null): RulesScope[] => (s ? [s, ...scopesOut(s.parent)] : []);

export const indexFile = (path: string, t: Flat, rules: RuleTable): RulesFile => {
    const { units, unitByNode, cardNames } = unitsOf(path, t, rules);
    const scopes = scopesOf(t, rules);
    const scopeAt = (n: number): RulesScope => scopes.all[scopes.enclosing[n]];
    const imports = rules.imports(t);
    const bindingNodes = bindNames(t, rules, imports, scopes, scopeAt, unitByNode);
    joinNonlocalWrites(scopes.all);
    const { members, bases } = membersOf(t, rules, units);
    const sites = sitesOf(t, rules, imports, bindingNodes, scopeAt);
    const importScope = new Map(imports.map((i) => [i, scopeAt(i.stmt)]));
    return { kind: "rules", path, rules, flat: t, units, cardNames, module: scopes.module, scopes: scopes.all, scopeOfNode: scopes.scopeOfNode, enclosing: scopes.enclosing, sites, imports, importScope, members, bases, unitByNode };
};

const KIND_ORDER: Record<UnitKind, number> = { class: 0, type: 1, namespace: 2, function: 3, method: 4, value: 5 };

type Definition = { r: FoundUnit & { node: number }; start: number; end: number };

/** In document order, an outer one before those it holds. Where two tags capture one node, the later `KIND_ORDER` kind wins. */
const definitionsOf = (t: Flat, rules: RuleTable): Definition[] => {
    const tagged = (t.tags ?? []).flatMap((c) => {
        const r = rules.unit(t, c.capture, c.node);
        return r ? [{ ...r, node: c.node }] : [];
    });
    const byNode = tagged.reduce((found, r) => {
        const prev = found.get(r.node);
        return !prev || KIND_ORDER[r.kind] > KIND_ORDER[prev.kind] ? found.set(r.node, r) : found;
    }, new Map<number, FoundUnit & { node: number }>());
    const found = (rules.extraUnits?.(t) ?? []).reduce((all, r) => (all.has(r.node) ? all : all.set(r.node, r)), byNode);
    return [...found.values()].map((r) => ({ r, start: t.start[r.outer], end: r.end ?? Math.max(t.end[r.outer], t.end[r.node]) })).sort((a, b) => a.start - b.start || b.end - a.end);
};

/** Where the comments right above a node start, with no blank line between. */
export const docStartOf = (t: Flat, n: number): number => {
    const siblings = t.parent[n] >= 0 ? children(t, t.parent[n]) : [n];
    const at = siblings.indexOf(n);
    const joins = (c: number, i: number) => isComment(t, c) && (t.text.slice(t.end[c], t.start[siblings[i + 1]]).match(/\n/g) ?? []).length <= 1;
    const loose = siblings.findLastIndex((c, i) => i < at && !joins(c, i));
    return t.start[siblings[loose + 1]];
};

const counted = (ids: ReadonlySet<string>, named: string, k = 2): string => (ids.has(`${named}:${k}`) ? counted(ids, named, k + 1) : `${named}:${k}`);

/** Adds the id to `ids`. `path:nameLine`, as every linker names units; two on one line take their names, then a count. */
export const uniqueId = (ids: Set<string>, path: string, nameLine: number, name: string): string => {
    const named = `${path}:${nameLine}:${name}`;
    const id = [`${path}:${nameLine}`, named].find((c) => !ids.has(c)) ?? counted(ids, named);
    ids.add(id);
    return id;
};

/** `lastNode`: the node each took in last, which a definition continuing it follows; `open`: the units holding the one being read, outermost first. */
type UnitScan = { units: Unit[]; unitByNode: Map<number, Unit>; ids: Set<string>; parentOf: Map<Unit, Unit>; lastNode: Map<Unit, number>; open: Unit[] };

/**
 * Functions, classes and types at any depth outside a function body, and the methods of classes. A function inside
 * another belongs to it; a definition that continues the one right before it (`continues`) joins its unit.
 */
const unitsOf = (path: string, t: Flat, rules: RuleTable): { units: Unit[]; unitByNode: Map<number, Unit>; cardNames: Map<string, string> } => {
    const take = (scan: UnitScan, { r, start, end }: Definition): UnitScan => {
        scan.open = dropRightWhile(scan.open, (u) => !(u.start <= start && end <= u.end));
        const parent = scan.open.at(-1);
        if (parent && (parent.kind === "function" || parent.kind === "method")) return scan;
        const name = textOf(t, r.nameNode);
        const last = scan.units.at(-1);
        if (last && scan.parentOf.get(last) === parent && last.name === name && rules.continues?.(t, getOrThrow(scan.lastNode, last), r.node)) {
            last.end = Math.max(last.end, end);
            last.endLine = lineOf(t, Math.max(last.start, last.end - 1));
            scan.lastNode.set(last, r.node);
            scan.unitByNode.set(r.node, last);
            return scan;
        }
        const nameStart = t.start[r.nameNode];
        const nameLine = lineOf(t, nameStart);
        const u: Unit = {
            id: uniqueId(scan.ids, path, nameLine, name),
            path,
            name,
            qname: parent ? `${parent.qname}.${name}` : name,
            kind: r.kind === "function" && parent && (parent.kind === "class" || parent.kind === "type") ? "method" : r.kind,
            start,
            end,
            startLine: lineOf(t, start),
            endLine: lineOf(t, Math.max(start, end - 1)),
            nameLine,
            docLine: lineOf(t, r.doc ?? docStartOf(t, r.outer)),
            nameStart,
            ...(parent ? { parent: parent.id } : {}),
            node: r.node,
            valueNode: r.node,
        };
        scan.units.push(u);
        scan.unitByNode.set(r.node, u);
        scan.lastNode.set(u, r.node);
        if (parent) scan.parentOf.set(u, parent);
        scan.open.push(u);
        return scan;
    };
    const { units, unitByNode, parentOf } = definitionsOf(t, rules).reduce<UnitScan>(take, { units: [], unitByNode: new Map(), ids: new Set(), parentOf: new Map(), lastNode: new Map(), open: [] });
    const cardNames = new Map(units.map((u) => [u.id, rules.cardName(t, u, parentOf.get(u))]));
    return { units, unitByNode, cardNames };
};

/** `all`: the module first, then each scope a node opens, so a scope's id is its index. */
type Scopes = { module: RulesScope; all: RulesScope[]; scopeOfNode: Map<number, RulesScope>; enclosing: Int32Array };

/** A node's scope is its nearest ancestor's that opens one, or the one around that where the rules read the node `outside`. */
const scopesOf = (t: Flat, rules: RuleTable): Scopes => {
    const module: RulesScope = { id: 0, node: 0, kind: "module", parent: null, names: new Map() };
    const all: RulesScope[] = [module];
    const scopeOfNode = new Map<number, RulesScope>([[0, module]]);
    const enclosing = new Int32Array(t.count);
    eachNode(t, (n) => {
        if (n === 0) return;
        const kind = rules.scope(t, n);
        if (!kind) {
            enclosing[n] = rules.outside?.(t, n) ? (all[enclosing[t.parent[n]]].parent?.id ?? 0) : enclosing[t.parent[n]];
            return;
        }
        const s: RulesScope = { id: all.length, node: n, kind, parent: all[enclosing[t.parent[n]]], names: new Map() };
        all.push(s);
        scopeOfNode.set(n, s);
        enclosing[n] = s.id;
    });
    return { module, all, scopeOfNode, enclosing };
};

const isWrite = (b: RulesBinding): boolean => b.kind !== "global" && b.kind !== "nonlocal";

/** Gives the tokens that bind: a name token that binds is no reference, except after `global` or `nonlocal`. */
const bindNames = (t: Flat, rules: RuleTable, imports: readonly RulesImport[], { module, all, enclosing }: Scopes, scopeAt: (n: number) => RulesScope, unitByNode: ReadonlyMap<number, Unit>): Set<number> => {
    const functionScopeOf = (s: RulesScope): RulesScope => scopesOut(s).find((x) => x.kind === "function" || x.kind === "module") ?? module;
    const lift = { function: functionScopeOf, module: () => module };
    /** A declaration binds in the scope around it, any other name where it's written; after `global x`, x binds at module level (Python). */
    const bindingScope = (nameNode: number, kind: BindingKind, name: string, opts: EmitOptions): RulesScope => {
        const written = kind === "def" || kind === "type" ? outerScope(all, enclosing, opts.unitNode ?? t.parent[nameNode]) : scopeAt(nameNode);
        const scope = opts.to ? lift[opts.to](written) : written;
        return kind !== "global" && scope !== module && functionScopeOf(scope).names.get(name)?.some((b) => b.kind === "global") ? module : scope;
    };
    const bindingNodes = new Set<number>();
    const emit: Emit = (nameNode, kind, opts = {}) => {
        const name = opts.name ?? textOf(t, nameNode);
        if (!name) return;
        if (kind !== "global" && kind !== "nonlocal") bindingNodes.add(nameNode);
        const scope = bindingScope(nameNode, kind, name, opts);
        const unit = opts.unitNode !== undefined ? unitByNode.get(opts.unitNode) : undefined;
        pushTo(scope.names, name, {
            name,
            node: nameNode,
            kind,
            scope,
            ...(unit ? { unit } : {}),
            ...(opts.import ? { import: opts.import } : {}),
            typeNode: opts.typeNode ?? -1,
            init: opts.init ?? -1,
            ...(opts.initResult !== undefined ? { initResult: opts.initResult } : {}),
            // A module's names are seen in the whole module: Go's package-level `var`.
            ...(opts.from !== undefined && scope !== module ? { from: opts.from } : {}),
        });
    };
    // An import binds its name where its statement stands, before what the statement's node binds: taken in tree order beside the walk.
    const binding = imports.filter((i) => i.bind >= 0).sort((a, b) => a.stmt - b.stmt);
    const taken = { count: 0 };
    eachNode(t, (n) => {
        // hot path: a cursor beside the walk over every node; a Map read at every node took Python, Go and Rust about 1% longer (8 rounds, CPU time).
        for (; taken.count < binding.length && binding[taken.count].stmt <= n; taken.count++) {
            const i = binding[taken.count];
            emit(i.bind, "import", { import: i, name: i.local });
        }
        if (n > 0) rules.binds(t, n, emit);
    });
    return bindingNodes;
};

/** A function that declares `nonlocal x` writes the x of the function around it that binds x (Python): its writes join that x's bindings. */
const joinNonlocalWrites = (scopes: readonly RulesScope[]) => scopes.forEach((s) => s.names.forEach((bs, name) => joinNonlocal(s, name, bs)));

const joinNonlocal = (s: RulesScope, name: string, bs: readonly RulesBinding[]) => {
    if (!bs.some((b) => b.kind === "nonlocal")) return;
    const writes = bs.filter(isWrite);
    const target = scopesOut(s.parent).find((x) => x.kind === "function" && x.names.get(name)?.some(isWrite));
    if (!target || writes.length === 0) return;
    s.names.set(name, bs.filter((b) => !writes.includes(b)));
    writes.forEach((b) => {
        b.scope = target;
        pushTo(target.names, name, b);
    });
};

const membersOf = (t: Flat, rules: RuleTable, units: readonly Unit[]): { members: Map<string, Members>; bases: Map<string, number[]> } => {
    const classes = units.flatMap((u) => {
        const cls = rules.classOf?.(t, u.node);
        return cls ? [{ id: u.id, bases: cls.bases }] : [];
    });
    const byParent = groupToMap(units, (u) => u.parent);
    const members = new Map(classes.map(({ id }): [string, Members] => [id, groupToMap(byParent.get(id) ?? [], (u) => u.name)]));
    const bases = new Map(classes.map(({ id, bases }) => [id, bases]));
    return { members, bases };
};

const refOf = (t: Flat, rules: RuleTable, n: number, expr: number): SiteRef => {
    if (rules.isCallee(t, expr)) return "call";
    return rules.isType(t, n) ? "type" : "value";
};

/** Every identifier that may refer to a declaration, then each imported name (`from x import f`, `use a::f`). */
const sitesOf = (t: Flat, rules: RuleTable, imports: readonly RulesImport[], bindingNodes: ReadonlySet<number>, scopeAt: (n: number) => RulesScope): RulesSite[] => {
    const importNodes = new Set(imports.map((i) => i.node));
    const siteAt = (n: number): RulesSite | null => {
        const role = rules.role(t, n);
        if (role.kind === "decl" || role.kind === "skip") return null;
        return {
            node: n,
            start: t.start[n],
            line: lineOf(t, t.start[n]),
            name: textOf(t, n),
            shape: role.kind,
            receiver: role.kind === "bare" ? -1 : role.receiver,
            ref: refOf(t, rules, n, role.expr),
            scope: scopeAt(n),
        };
    };
    const named: RulesSite[] = [];
    // hot path: one walk over every node; with eachNode's loops and bindNames' cursor, it took Python, Go and Rust from 3.1% slower to under 1% (8 rounds, CPU time).
    for (let n = 0; n < t.count; n++) {
        if (!rules.identifiers.has(t.type[n]) || bindingNodes.has(n) || importNodes.has(n)) continue;
        const site = siteAt(n);
        if (site) named.push(site);
    }
    const imported = imports.flatMap((i): RulesSite[] => (i.name === null || i.name === "*" || i.node < 0 ? [] : [{ node: i.node, start: t.start[i.node], line: lineOf(t, t.start[i.node]), name: i.name, shape: "bare", receiver: -1, ref: "import", scope: scopeAt(i.node) }]));
    return [...named, ...imported];
};
