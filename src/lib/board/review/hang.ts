/** Tests and file cards hang under the thread they link into, so their strings run straight up. */

import { groupBy, uniqBy } from "../../../vendor/es-toolkit.ts";
import type { Draft, Pin } from "../review.ts";

const firstBands = (pins: readonly Pin[]): Map<string, number> => new Map(uniqBy(pins, (p) => p.id).map((p) => [p.id, p.band]));

export const hang = (board: Draft): Draft => {
    const restBand = board.bands.length;
    const flow = board.pins.filter((p) => p.lane === "flow");
    const flowBands = firstBands(flow);
    const codeBands = firstBands(flow.filter((p) => p.kind === "change" || p.kind === "file"));
    const linksFrom = groupBy(board.links, (l) => l.from);
    const rest = (p: Pin): Pin => ({ ...p, lane: "rest", band: restBand });
    return {
        ...board,
        pins: board.pins.map((p): Pin => {
            const links = linksFrom[p.id] ?? [];
            if (p.kind === "test") {
                const bands = links.filter((l) => l.kind === "tests").flatMap((l) => codeBands.get(l.to) ?? []);
                return bands.length > 0 ? { ...p, lane: "under", band: Math.min(...bands) } : rest(p);
            }
            if (p.kind !== "file" || p.lane === "flow") return p;
            const bands = new Set(links.map((l) => flowBands.get(l.to)));
            const [band] = bands;
            return bands.size === 1 && band !== undefined ? { ...p, lane: "under", band } : rest(p);
        }),
    };
};
