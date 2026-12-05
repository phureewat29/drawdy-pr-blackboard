import { CLASSY, createResolution } from "../../engine/rule-resolution.ts";
import { named, type Resolver } from "../../engine/pack.ts";
import { reaches } from "./build.ts";
import { goModuleFiles } from "./modules.ts";
import { GO_TYPING } from "./typing.ts";

const program: Resolver["program"] = (files, ctx) => {
    const { siteUnit, ownType, fileOf } = createResolution(files, ctx, GO_TYPING, goModuleFiles);
    return (f, s) => {
        const u = siteUnit(f, s);
        // A declaration under a build constraint this file doesn't share names nothing.
        if (!u || !reaches(f, fileOf(u)) || ownType(f, s.start, u)) return [];
        // `T(v)` converts v: it uses the type.
        return named(u, s.ref === "call" && CLASSY.has(u.kind) ? "type" : s.ref);
    };
};

export const GO_RESOLVER: Resolver = { program };
