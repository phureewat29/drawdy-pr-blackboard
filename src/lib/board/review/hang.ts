/**
 * Tests and file cards hang under the thread they link into, so their strings run straight up. A card that links into
 * no thread hangs under a thread made of its file alone, so the file's cards sit together.
 */

import { groupBy, uniq, uniqBy } from "../../../vendor/es-toolkit.ts";
import type { Draft, Pin } from "../review.ts";

const firstBands = (pins: readonly Pin[]): Map<string, number> => new Map(uniqBy(pins, (p) => p.id).map((p) => [p.id, p.band]));

/** Each file that a thread is made of alone, and the first such thread. */
const ownThreads = (flow: readonly Pin[]): Map<string, number> => {
    const byBand = groupBy(
        flow.filter((p) => p.kind !== "pr"),
        (p) => String(p.band)
    );
    const own = Object.entries(byBand).flatMap(([band, pins]) => {
        const paths = uniq(pins.map((p) => p.path));
        return paths.length === 1 && paths[0] !== undefined ? [[paths[0], Number(band)] as const] : [];
    });
    return new Map(own.toSorted(([, a], [, b]) => b - a));
};

export const hang = (board: Draft): Draft => {
    const restBand = board.bands.length;
    const flow = board.pins.filter((p) => p.lane === "flow");
    const flowBands = firstBands(flow);
    const codeBands = firstBands(flow.filter((p) => p.kind === "change" || p.kind === "file"));
    const byFile = ownThreads(flow);
    const linksFrom = groupBy(board.links, (l) => l.from);
    const rest = (p: Pin): Pin => {
        const band = p.path === undefined ? undefined : byFile.get(p.path);
        return band === undefined ? { ...p, lane: "rest", band: restBand } : { ...p, lane: "under", band };
    };
    return {
        ...board,
        pins: board.pins.map((p): Pin => {
            const links = linksFrom[p.id] ?? [];
            if (p.kind === "test") {
                const bands = links.filter((l) => l.kind === "tests").flatMap((l) => codeBands.get(l.to) ?? []);
                return bands.length > 0 ? { ...p, lane: "under", band: Math.min(...bands) } : rest(p);
            }
            if (p.lane === "flow") return p;
            if (p.kind !== "file") return rest(p);
            const bands = new Set(links.map((l) => flowBands.get(l.to)));
            const [band] = bands;
            return bands.size === 1 && band !== undefined ? { ...p, lane: "under", band } : rest(p);
        }),
    };
};
