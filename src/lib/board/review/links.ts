import { addedLines, allLines } from "../diff.ts";
import { groupBy, memoize, minBy, sortBy, uniq, uniqBy } from "../../../vendor/es-toolkit.ts";
import { groupToMap } from "../../core/maps.ts";
import type { Ref } from "../../engine/pack.ts";
import { isDeclaration, type CodePin, type Link, type LinkKind, type Pin } from "../review.ts";
import type { Flat } from "../../engine/syntax.ts";
import type { BoardContext } from "./cards.ts";

type Region = { pin: CodePin; path: string; start: number; end: number };

const lineStart = (t: Flat, line: number) => (line > t.lineStarts.length ? t.text.length : t.lineStarts[Math.max(0, line - 1)]);
const lineEnd = (t: Flat, line: number) => (line < t.lineStarts.length ? t.lineStarts[line] : t.text.length);

const regionsOf = (pins: readonly CodePin[], { facts, units }: BoardContext) => {
    const pinIds = new Set(pins.map((p) => p.id));
    const changedUnits = groupBy([...units.values()], (u) => u.path);
    const unitOf = (p: CodePin) => units.get(p.id) ?? (p.kind === "context" ? facts.get(p.path)?.units.find((u) => `ctx:${u.id}` === p.id) : undefined);
    const unitPins = pins.flatMap((p) => {
        const u = unitOf(p);
        return u ? [{ p, u }] : [];
    });
    const filePins = pins.flatMap((p) => {
        const t = p.kind === "file" || p.kind === "test" ? facts.get(p.path)?.flat : undefined;
        return t ? [{ p, t }] : [];
    });
    const fileRegions = ({ p, t }: { p: CodePin; t: Flat }): Region[] =>
        p.kind === "file" && p.ranges
            ? p.ranges.map((r) => ({ pin: p, path: p.path, start: lineStart(t, r.from), end: lineEnd(t, r.to) }))
            : [{ pin: p, path: p.path, start: 0, end: t.text.length }];
    // A declaration card stands for its unit and the changed units nested in it with no card of their own, the last card asked winning.
    const byUnits = new Map(
        unitPins.flatMap(({ p, u }) => [u, ...(changedUnits[u.path] ?? []).filter((x) => x !== u && u.start <= x.start && x.end <= u.end && !pinIds.has(x.id))].map((x) => [x.id, p.id] as const))
    );
    // A whole file card stands for its changed units left, the first such card winning.
    const byFiles = filePins
        .filter(({ p }) => p.kind === "file" && !p.ranges)
        .flatMap(({ p }) => (changedUnits[p.path] ?? []).filter((x) => !byUnits.has(x.id)).map((x) => [x.id, p.id] as const));
    return {
        regions: new Map<CodePin, Region[]>([...unitPins.map(({ p, u }): [CodePin, Region[]] => [p, [{ pin: p, path: p.path, start: u.start, end: u.end }]]), ...filePins.map((f): [CodePin, Region[]] => [f.p, fileRegions(f)])]),
        represented: new Map([...byUnits, ...uniqBy(byFiles, ([id]) => id)]),
        unitOfPin: new Map(unitPins.map(({ p, u }) => [p, u])),
    };
};

const startRow = (calls: readonly number[], rows: readonly number[], changed: ReadonlySet<number>): number | undefined =>
    calls.find((n) => changed.has(n)) ?? calls[0] ?? rows.find((n) => changed.has(n)) ?? rows[0];

const kindOf = (from: CodePin, calls: readonly number[], refs: readonly Ref[]): LinkKind => {
    if (from.kind === "test") return "tests";
    if (from.kind === "context") return "context";
    if (calls.length > 0) return "calls";
    return refs.some((r) => r.ref !== "import" && r.ref !== "export") ? "uses" : "imports";
};

const readsOf = (kind: LinkKind, calls: readonly number[]): Link["reads"] => {
    if (kind !== "context") return undefined;
    return calls.length > 0 ? "calls" : "uses";
};

const ascending = (lines: readonly number[]) => sortBy(uniq(lines), [(n) => n]);

export const linksOf = (pins: readonly Pin[], ctx: BoardContext): Link[] => {
    const cards = pins.filter((p) => p.kind !== "pr");
    const { regions, represented, unitOfPin } = regionsOf(cards, ctx);
    const regionsIn = groupBy([...regions.values()].flat(), (r) => r.path);
    const pinAt = (path: string, offset: number): CodePin | undefined => minBy((regionsIn[path] ?? []).filter((r) => offset >= r.start && offset < r.end), (r) => r.end - r.start)?.pin;
    const holds = (a: CodePin, b: CodePin) => {
        const ra = regions.get(a) ?? [];
        const rb = regions.get(b) ?? [];
        return rb.length > 0 && rb.every((y) => ra.some((x) => x.path === y.path && x.start <= y.start && y.end <= x.end));
    };
    const isUnitCard = (p: CodePin) => isDeclaration(p) && unitOfPin.has(p);
    const pinById = new Map(cards.map((p) => [p.id, p]));

    // A name with no card of its own falls back to its `alt`'s: a constructor's class.
    const pairsOf = (r: Ref): { from: CodePin; to: CodePin; r: Ref }[] => {
        const from = pinAt(r.path, r.start);
        if (!from) return [];
        return r.units.flatMap((u) => {
            const to = pinById.get(represented.get(u.id) ?? (r.alt ? represented.get(r.alt.id) : undefined) ?? "");
            return to && to !== from && !(isUnitCard(from) && isUnitCard(to) && (holds(from, to) || holds(to, from))) ? [{ from, to, r }] : [];
        });
    };
    const pairs = groupToMap(ctx.refs.flatMap(pairsOf), ({ from, to }) => `${from.id}>${to.id}`);

    const fileByPath = new Map(ctx.files.map((f) => [f.path, f]));
    const changedIn = memoize((path: string) => addedLines(allLines(fileByPath.get(path)?.hunks ?? [])));
    return [...pairs.values()].map((shared) => {
        const { from, to } = shared[0];
        const rs = uniq(shared.map((x) => x.r));
        const calls = ascending(rs.filter((r) => r.ref === "call").map((r) => r.line));
        const all = ascending(rs.map((r) => r.line));
        const kind = kindOf(from, calls, rs);
        const reads = readsOf(kind, calls);
        const at = startRow(calls, all, changedIn(from.path));
        return {
            id: `${kind}:${from.id}>${to.id}`,
            from: from.id,
            to: to.id,
            kind,
            ...(reads ? { reads } : {}),
            ...(at !== undefined ? { at } : {}),
            rows: kind === "calls" || reads === "calls" ? calls : all,
        };
    });
};
