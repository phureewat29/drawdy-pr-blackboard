import { countBy, groupBy, mapValues, sortBy } from "../../../vendor/es-toolkit.ts";
import { reachable } from "../../core/lists.ts";
import type { Band, Pin } from "../review.ts";

export type Edge = { from: string; to: string };

export const adjacency = (edges: readonly Edge[]): Record<string, string[]> => mapValues(groupBy(edges, (e) => e.from), (es) => es.map((e) => e.to));

const components = (ids: readonly string[], edges: readonly Edge[]): string[][] => {
    const known = new Set(ids);
    const next = adjacency([...edges, ...edges.map((e) => ({ from: e.to, to: e.from }))]);
    const neighbours = (id: string) => (next[id] ?? []).filter((n) => known.has(n));
    // Each group in the order its first id comes, its ids in their own order: one pass, as a PR may have thousands.
    const groupOf = new Map<string, string[]>();
    return ids.flatMap((id) => {
        const joined = groupOf.get(id);
        if (joined) return void joined.push(id), [];
        const group = [id];
        reachable([id], neighbours).forEach((member) => groupOf.set(member, group));
        return [group];
    });
};

const layers = (ids: readonly string[], edges: readonly Edge[]): ((id: string) => number) => {
    const known = new Set(ids);
    const out = adjacency(edges.filter((e) => known.has(e.from) && known.has(e.to) && e.from !== e.to));

    // `kept`: the edges that close no cycle.
    const walk: { colour: Map<string, "open" | "done">; kept: Edge[] } = { colour: new Map(), kept: [] };
    // An edge to a node still open closes a cycle, so the order is the point.
    // hot path: as recursion, depth first overflowed the stack on oven-sh/bun#30412's chains.
    for (const root of ids) {
        if (walk.colour.has(root)) continue;
        walk.colour.set(root, "open");
        const stack = [{ from: root, nexts: out[root] ?? [], at: 0 }];
        // hot path: the stack recursion overflowed, one frame a node.
        while (stack.length > 0) {
            const frame = stack[stack.length - 1];
            if (frame.at === frame.nexts.length) {
                stack.pop();
                walk.colour.set(frame.from, "done");
                continue;
            }
            const next = frame.nexts[frame.at++];
            const colour = walk.colour.get(next);
            if (colour === "open") continue;
            walk.kept.push({ from: frame.from, to: next });
            if (colour) continue;
            walk.colour.set(next, "open");
            stack.push({ from: next, nexts: out[next] ?? [], at: 0 });
        }
    }

    // With the cycles' edges gone, each id's column is one past its deepest caller's, met in topological order.
    const callees = adjacency(walk.kept);
    const waiting = countBy(walk.kept, (e) => e.to);
    const depth = new Map(ids.map((id) => [id, 0]));
    const order = ids.filter((id) => !waiting[id]);
    // `order` grows as it is walked: an id joins once its last caller is done.
    // hot path: as recursion, this overflowed the stack on oven-sh/bun#30412.
    for (const id of order) {
        // hot path: each caller's edges, inside the walk above.
        for (const callee of callees[id] ?? []) {
            depth.set(callee, Math.max(depth.get(callee) ?? 0, (depth.get(id) ?? 0) + 1));
            waiting[callee] -= 1;
            if (waiting[callee] === 0) order.push(callee);
        }
    }
    return (id) => depth.get(id) ?? 0;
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
