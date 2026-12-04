import type { RulesBinding, RulesFile } from "../rule-table.ts";
import type { Unit } from "../pack.ts";

export type Val =
    | { kind: "unit"; unit: Unit }
    | { kind: "module"; files: RulesFile[]; spec: string }
    | { kind: "instance"; key: string }
    | { kind: "class"; key: string }
    /** Python's `super()` in a method of the class `key`. */
    | { kind: "super"; key: string }
    | { kind: "none"; why: string };

// `why` is read back in one place: `throughStars` (values.ts) tells a star module not read from one that lacks the name.
export const NONE = (why: string): Val => ({ kind: "none", why });

export const MAX_DEPTH = 40;

export const CLASSY = new Set(["class", "type"]);

export const classUnit = (v: Val): Unit | undefined => (v.kind === "unit" && CLASSY.has(v.unit.kind) ? v.unit : undefined);

/** The one answer several files give for a name (a package spread over files); null when they differ. */
export const agreed = (vs: readonly Val[]): Val | null => {
    const first = vs[0]?.kind === "unit" ? vs[0].unit : undefined;
    if (first && vs.every((v) => v.kind === "unit" && v.unit === first)) return vs[0];
    return vs.length === 1 ? vs[0] : null;
};

/** A joined definition binds one unit more than once. */
export const unitOfAll = (bs: readonly RulesBinding[]): Unit | undefined => {
    const first = bs[0]?.unit;
    return first && bs.every((b) => b.unit === first) ? first : undefined;
};
