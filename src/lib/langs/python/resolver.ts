import { createResolution } from "../../engine/rule-resolution.ts";
import { named, type Resolver } from "../../engine/pack.ts";
import { pythonModuleFiles } from "./modules.ts";
import { PYTHON_TYPING } from "./typing.ts";

const program: Resolver["program"] = (files, ctx) => {
    const { siteUnit } = createResolution(files, ctx, PYTHON_TYPING, pythonModuleFiles);
    return (f, s) => named(siteUnit(f, s), s.ref);
};

export const PYTHON_RESOLVER: Resolver = { program };
