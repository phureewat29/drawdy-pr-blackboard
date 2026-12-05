import type { RulesLinker } from "../../engine/pack.ts";
import { KOTLIN } from "./index.ts";
import { kotlinProgram } from "./program.ts";
import { isImport, KOTLIN_RULES, UNITS } from "./rules.ts";
import { kotlinWants } from "./wants.ts";

export const KOTLIN_LINKER: RulesLinker = {
    kind: "rules",
    packs: [KOTLIN],
    units: UNITS,
    rules: KOTLIN_RULES,
    resolver: { program: kotlinProgram },
    isImport,
    wants: kotlinWants,
};
