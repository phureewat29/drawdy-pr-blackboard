import type { CycleScope } from "../../core/memo.ts";
import { castsIn, type Cast } from "./cast-sites.ts";
import type { Contracts } from "./contracts.ts";
import type { Files } from "./files.ts";
import type { Core, KFile } from "./model.ts";
import { CLASS_LIKE, FUNCTIONS, outermostAbove, within } from "./nodes.ts";

const DECLARATIONS: ReadonlySet<string> = new Set([...FUNCTIONS, "property_declaration"]);

export const createCasts = (fx: Files, contracts: Contracts, core: Pick<Core, "framesAt">, { perKey }: CycleScope) => {
    const { framesAt } = core;
    const { castByCall, readScope } = contracts;
    const { casters } = fx;

    const castNames = perKey(new Map<string, Cast[]>(), (f: KFile, fn: number) => castsIn(f, fn, casters));

    /**
     * Whether a value read by its last name (`x`, `prop`, `this`) may be smart cast at a node: the outermost
     * declaration around (else the outermost class: a parameter's default, a supertype's argument) checks, casts or
     * assigns it before the node. Code after it can't: a loop's body starts from what its entry knows, a lambda from
     * where it's written.
     */
    const mayCast = (f: KFile, n: number, name: string): boolean => {
        const t = f.t;
        const declaration = outermostAbove(t, n, DECLARATIONS);
        const top = declaration >= 0 ? declaration : outermostAbove(t, n, CLASS_LIKE);
        return (castNames(f, Math.max(top, 0)).get(name) ?? []).some((c) => c.own !== n && t.start[c.at] < t.start[n] && (c.scope < 0 || within(t, n, c.scope)) && (c.call < 0 || castByCall(f, c.call)) && (c.read < 0 || within(t, n, readScope(f, c.read))));
    };

    const thisMayCast = (f: KFile, n: number): boolean => framesAt(f, n).length > 0 && mayCast(f, n, "this");

    return { mayCast, thisMayCast };
};
