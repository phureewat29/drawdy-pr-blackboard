import { memoize, uniqBy } from "../../../vendor/es-toolkit.ts";
import type { CodePin, ReviewFile } from "../review.ts";

// Kept per review: a big PR's bottom row ranks thousands of cards.
const rolesOf = memoize((files: readonly ReviewFile[]) => new Map(uniqBy(files, (f) => f.path).map((f) => [f.path, f.role])), { cache: new WeakMap() });

const ROLE_RANK: Partial<Record<ReviewFile["role"], number>> = { docs: 1, config: 1, generated: 2 };

export const laneRank = (pin: CodePin, files: readonly ReviewFile[]): [number, string, number] => {
    const role = rolesOf(files).get(pin.path) ?? "code";
    return [ROLE_RANK[role] ?? 0, pin.path, pin.from];
};
