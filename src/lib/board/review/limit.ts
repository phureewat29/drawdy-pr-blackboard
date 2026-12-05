/**
 * Every order runs band by band, so the bands left are always the first ones. When a thread has more entries than the
 * board has room, the cards nearest them share no string, so two more orders are tried: parts of each thread grown
 * from its entries along links, and along calls alone. The order sharing more calls wins, then more links: calls
 * outrank type uses, which can join a whole file's declarations into one thread. On a tie, the first.
 */

import { groupBy, sortBy, sumBy } from "../../../vendor/es-toolkit.ts";
import { LIMITS } from "../limits.ts";
import { getOrThrow } from "../../core/maps.ts";
import type { Draft, Pin, Review, ReviewFile } from "../review.ts";
import { laneRank } from "./lane-rank.ts";
import { adjacency } from "./threads.ts";

export const limit = (board: Draft, files: readonly ReviewFile[]): Draft => (board.pins.length <= LIMITS.cards ? board : keepOnly(board, bestCut(board, files)));

const bestCut = ({ pins, bands, links }: Draft, files: readonly ReviewFile[]): Set<string> => {
    const index = new Map(pins.map((p, i) => [p.id, i]));
    const orderOf = (id: string) => getOrThrow(index, id);
    const inBand = groupBy(pins, (p) => p.band);
    const flow = (b: number) => sortBy((inBand[b] ?? []).filter((p) => p.lane === "flow" && p.kind !== "pr" && p.kind !== "context"), [(p) => p.column]);
    const tail = (b: number) => {
        const band = inBand[b] ?? [];
        return [...band.filter((p) => p.kind === "context"), ...band.filter((p) => p.lane === "under")];
    };
    const rest = sortBy(
        pins.flatMap((p) => (p.kind !== "pr" && p.lane === "rest" ? [{ p, rank: laneRank(p, files) }] : [])),
        [({ rank }) => rank[0], ({ p }) => -(p.add + p.del), ({ rank }) => rank[1], ({ rank }) => rank[2]]
    ).map(({ p }) => p);
    const nearest = [pins[0], ...bands.flatMap((_, b) => [...flow(b), ...tail(b)]), ...rest];

    const linksTo = adjacency(links);
    const callsTo = adjacency(links.filter((l) => l.kind === "calls"));
    const linked = adjacency([...links, ...links.map((l) => ({ from: l.to, to: l.from }))]);
    type Via = Record<string, string[]>;
    const shared = (ids: ReadonlySet<string>, via: Via) => sumBy([...ids], (id) => (via[id] ?? []).filter((x) => ids.has(x)).length);
    const grow = (entry: Pin, members: ReadonlySet<string>, from: ReadonlySet<string>, via: Via): ReadonlySet<string> => {
        const walk: { tree: Set<string>; seen: Set<string> } = { tree: new Set(from), seen: new Set() };
        const full = () => walk.tree.size >= LIMITS.part;
        const level = (frontier: readonly string[]): void => {
            const below = frontier.flatMap((id) => {
                if (full() || walk.seen.has(id)) return [];
                walk.seen.add(id);
                walk.tree.add(id);
                const next = (via[id] ?? []).filter((x) => members.has(x) && !walk.seen.has(x));
                return sortBy(next, [(x) => -(via[x]?.length ?? 0), orderOf]).slice(0, 3);
            });
            if (below.length > 0 && !full()) level(below);
        };
        level([entry.id]);
        return walk.tree;
    };
    const firstColumn = (members: Pin[]) => {
        const first = Math.min(...members.map((p) => p.column));
        return members.filter((p) => p.column === first);
    };
    const uncalled = (members: Pin[]) => {
        const called = new Set(members.flatMap((p) => callsTo[p.id] ?? []));
        return members.filter((p) => !called.has(p.id));
    };
    const part = (b: number, via: Via, entriesOf: (members: Pin[]) => Pin[]): Pin[] => {
        const members = flow(b);
        if (members.length <= LIMITS.part) return [...members, ...tail(b)];
        const ids = new Set(members.map((p) => p.id));
        const firsts = entriesOf(members);
        const entries = sortBy(
            firsts.map((e) => ({ e, own: shared(grow(e, ids, new Set(), via), via) })),
            [({ own }) => -own, ({ e }) => orderOf(e.id)]
        ).map(({ e }) => e);
        const tree = entries.reduce<ReadonlySet<string>>((grown, e) => (grown.size < LIMITS.part ? grow(e, ids, grown, via) : grown), new Set());
        return [...members.filter((p) => tree.has(p.id)), ...tail(b).filter((p) => (linked[p.id] ?? []).some((x) => tree.has(x)))];
    };
    const grownAlong = (parts: Pin[][]) => {
        const inParts = new Set(parts.flat().map((p) => p.id));
        return [pins[0], ...parts.flat(), ...bands.flatMap((_, b) => [...flow(b), ...tail(b)].filter((p) => !inParts.has(p.id))), ...rest];
    };
    const callParts = bands.map((_, b) => part(b, callsTo, uncalled));
    const grown = grownAlong(bands.map((_, b) => part(b, linksTo, firstColumn)));
    const grownByCalls = grownAlong(sortBy(callParts, [(ps) => -shared(new Set(ps.map((p) => p.id)), callsTo), (ps) => callParts.indexOf(ps)]));

    const cut = (order: Pin[]) => new Set(order.slice(0, LIMITS.cards).map((p) => p.id));
    const beats = (ids: ReadonlySet<string>, best: ReadonlySet<string>) => {
        const [calls, bestCalls] = [shared(ids, callsTo), shared(best, callsTo)];
        return calls > bestCalls || (calls === bestCalls && shared(ids, linksTo) > shared(best, linksTo));
    };
    return [grown, grownByCalls].map(cut).reduce((best, ids) => (beats(ids, best) ? ids : best), cut(nearest));
};

const keepOnly = (board: Draft, keep: ReadonlySet<string>): Draft => {
    const inBand = groupBy(board.pins, (p) => p.band);
    const kept = [...board.bands.keys()].filter((b) => (inBand[b] ?? []).some((p) => p.lane === "flow" && p.kind !== "pr" && keep.has(p.id)));
    const renumber = new Map(kept.map((b, i) => [b, i]));
    const bandOf = (p: Pin) => {
        // The PR card heads the first band kept, whichever that is.
        if (p.kind === "pr") return 0;
        return p.lane === "rest" ? kept.length : (renumber.get(p.band) ?? kept.length);
    };
    return {
        ...board,
        pins: board.pins.filter((p) => keep.has(p.id)).map((p) => ({ ...p, band: bandOf(p) })),
        bands: kept.map((b) => ({ entries: board.bands[b].entries.filter((id) => keep.has(id)) })),
    };
};

export const unpinnedOf = (board: Draft, files: readonly ReviewFile[]): Review["unpinned"] => {
    const pinned = new Set(board.pins.map((p) => p.id));
    const lost = board.mode === "units" ? files.flatMap((f) => f.units).filter((s) => !pinned.has(s.id)) : [];
    const carded = new Set(board.pins.map((p) => p.path));
    const counted = new Set(lost.map((s) => s.path));
    return { functions: lost.length, files: files.filter((f) => !carded.has(f.path) && !counted.has(f.path)).length };
};
