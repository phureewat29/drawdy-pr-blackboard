import { mapAllOrNull } from "../../core/lists.ts";
import type { Unit } from "../../engine/pack.ts";
import { uniqBy } from "../../../vendor/es-toolkit.ts";
import { exunitImports, importsGive } from "./imports.ts";
import type { Ctx, File } from "./model.ts";
import { EXUNIT, FORMS, KERNEL } from "./names.ts";
import { whichOf } from "./nodes.ts";
import { defsNamed, FUNCTIONS, PUBLIC, unitOfDefs, type Dir, type Outline } from "./outline.ts";
import type { Uses } from "./uses.ts";

/** Each module an import in scope names, with the latest import of it. */
const importedModules = (o: Outline, seen: readonly Dir[]): Map<string, Dir> =>
    new Map(
        uniqBy(
            seen.flatMap((d) => {
                const target = d.kind === "import" && d.target ? o.targetOf(d) : null;
                return target ? [[target, d] as const] : [];
            }),
            ([target]) => target
        )
    );

export const createScope = ({ usedModules, projectModule, useTarget, injectedBy }: Uses) => {
    /**
     * Kernel gives everything, unless an `import Kernel` in scope leaves it out, or may (`import :"Elixir.Kernel"`), or
     * a `use` of a module read may: one whose quotes import Kernel so, or can't be read. A `use` of a module no file read
     * may too: a limit of this reading.
     */
    const kernelGives = (file: File, seen: readonly Dir[], fn: string, arity: number): boolean =>
        usedModules(file, seen).every(({ r, which }) => injectedBy(r, which)?.dirs.every((d) => d.kind !== "import" || d.named !== "Kernel" || importsGive(file.o, [d], "Kernel", fn, arity)) ?? false) &&
        (!seen.some((d) => d.kind === "import" && (file.o.targetOf(d) ?? "Kernel") === "Kernel") || importsGive(file.o, seen, "Kernel", fn, arity));

    /** A `use` of ExUnit's modules as their `__using__`'s imports, a `use` of a module read as its quotes', latest first. */
    const asImports = (file: File, d: Dir): readonly Dir[] => {
        if (d.kind !== "use") return [d];
        const known = exunitImports(d, file.o.targetOf(d) ?? "");
        if (known) return known;
        const r = useTarget(file, d);
        const inj = r && injectedBy(r, whichOf(file.t, d.node));
        return inj ? [...inj.dirs].reverse() : [d];
    };

    /** Any other import giving the name would make the call ambiguous, which fails to compile. */
    const exunitGives = (file: File, seen: readonly Dir[], fn: string, arity: number): boolean => {
        const provider = EXUNIT.get(`${fn}/${arity}`);
        return !!provider && importsGive(file.o, seen.flatMap((d) => asImports(file, d)), provider, fn, arity);
    };

    const builtInCall = (file: File, seen: readonly Dir[], fn: string, arity: number): boolean =>
        FORMS.has(fn) || (KERNEL.has(fn) && kernelGives(file, seen, fn, arity)) || exunitGives(file, seen, fn, arity);

    /** The one public function the imports in scope give; none when one gives a macro of that name. */
    const importedFunction = (file: File, seen: readonly Dir[], fn: string, arity: number): Unit | null => {
        const units = mapAllOrNull(importedModules(file.o, seen), ([mod, d]): Unit[] | null => {
            const r = importsGive(file.o, seen, mod, fn, arity) ? projectModule(file, mod, file.o.visible(d.node, d.start)) : null;
            const defs = r ? defsNamed(r.file.o, r.mod, fn, arity).filter((def) => !def.kind.endsWith("p")) : [];
            if (!r || defs.length === 0) return [];
            const u = unitOfDefs(r.file.units, defs, PUBLIC);
            return u && [u];
        });
        const found = new Set(units?.flat());
        const [one] = found;
        return found.size === 1 ? one : null;
    };

    /** In a function, its own definition, else an import's; in the module's body, an import's alone: the module's own functions don't exist yet. */
    const localFunction = (file: File, { mod, fun }: Ctx, seen: readonly Dir[], fn: string, arity: number): Unit | null => {
        if (!mod || mod.kind === "defprotocol") return null;
        const own = fun ? defsNamed(file.o, mod, fn, arity) : [];
        return own.length > 0 ? unitOfDefs(file.units, own, FUNCTIONS) : importedFunction(file, seen, fn, arity);
    };

    return { kernelGives, exunitGives, builtInCall, importedFunction, localFunction };
};

export type Scope = ReturnType<typeof createScope>;
