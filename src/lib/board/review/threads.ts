import { groupBy, mapValues, memoize, sortBy } from "../../../vendor/es-toolkit.ts";
import { reachable } from "../../core/lists.ts";
import type { Band, Pin } from "../review.ts";

export type Edge = { from: string; to: string };

export const adjacency = (edges: readonly Edge[]): Record<string, string[]> => mapValues(groupBy(edges, (e) => e.from), (es) => es.map((e) => e.to));

const components = (ids: readonly string[], edges: readonly Edge[]): string[][] => {
    const known = new Set(ids);
    const next = adjacency([...edges, ...edges.map((e) => ({ from: e.to, to: e.from }))]);
    const neighbours = (id: string) => (next[id] ?? []).filter((n) => known.has(n));
    const groupsOf = (left: readonly string[]): string[][] => {
        if (left.length === 0) return [];
        const group = new Set(reachable([left[0]], neighbours));
        return [left.filter((id) => group.has(id)), ...groupsOf(left.filter((id) => !group.has(id)))];
    };
    return groupsOf(ids);
};

const layers = (ids: readonly string[], edges: readonly Edge[]): ((id: string) => number) => {
    const known = new Set(ids);
    const out = adjacency(edges.filter((e) => known.has(e.from) && known.has(e.to) && e.from !== e.to));

    // `kept`: the edges that close no cycle.
    const walk: { colour: Map<string, "open" | "done">; kept: Edge[] } = { colour: new Map(), kept: [] };
    const visit = (from: string | null, nexts: readonly string[]): void => {
        // hot path: a depth-first state machine; an edge to a node still open closes a cycle, so the order is the point.
        for (const next of nexts) {
            const colour = walk.colour.get(next);
            if (colour === "open") continue;
            if (from !== null) walk.kept.push({ from, to: next });
            if (colour) continue;
            walk.colour.set(next, "open");
            visit(next, out[next] ?? []);
            walk.colour.set(next, "done");
        }
    };
    visit(null, ids);

    // With the cycles' edges gone, each id's column is one past its deepest caller's.
    const callers = adjacency(walk.kept.map((e) => ({ from: e.to, to: e.from })));
    const depth = memoize((id: string): number => Math.max(0, ...(callers[id] ?? []).map((c) => depth(c) + 1)));
    return depth;
};

export const layThreads = (ids: readonly string[], edges: readonly Edge[], pinOf: (id: string, band: number, column: number) => Pin): { pins: Pin[]; bands: Band[] } => {
    const threads = sortBy(
        components(ids, edges).filter((g) => g.length >= 2),
        [(g) => -g.length]
    );
    const threadOf = new Map(threads.flatMap((members, b) => members.map((id) => [id, b] as const)));
    const depths = threads.map((members, b) => layers(members, edges.filter((e) => threadOf.get(e.from) === b && threadOf.get(e.to) === b)));
    return {
        pins: threads.flatMap((members, b) => members.map((id) => pinOf(id, b, depths[b](id) + 1))),
        bands: threads.map((members, b) => ({ entries: members.filter((id) => depths[b](id) === 0) })),
    };
};
