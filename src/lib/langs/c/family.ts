/** Shared by C's and C++'s linkers, since C's headers are C++'s files. */

import type { RuleTable } from "../../engine/rule-table.ts";
import { C_FAMILY_RESOLVER } from "./resolver.ts";
import { cardName, functionUnits, typeUnit } from "./units.ts";
import { cWants } from "./wants.ts";

export const C_LINKING = {
    resolver: C_FAMILY_RESOLVER,
    wants: cWants,
    units: { unit: typeUnit, extraUnits: functionUnits, cardName } satisfies Pick<RuleTable, "unit" | "extraUnits" | "cardName">,
};
