import type { RulesFile } from "../../engine/rule-table.ts";
import type { ModuleContext, Unit } from "../../engine/pack.ts";
import { createFileScope } from "./file-scope.ts";
import type { KClass, KDecl, KFile } from "./model.ts";
import { createMpp } from "./mpp.ts";
import { isClass, type ClassDecl } from "./outline.ts";
import { indexTables } from "./tables.ts";

export type Files = ReturnType<typeof indexFiles>;

export const indexFiles = (files: readonly RulesFile[], ctx: ModuleContext) => {
    const tables = indexTables(files, ctx);
    const { kfiles, casters, classOfDecl, annotationClasses, dslMarkers } = tables;

    const classAt = (f: KFile, node: number): KClass | undefined => {
        const d = f.o.byNode.get(node);
        return d && isClass(d) ? classOfDecl.get(d) : undefined;
    };

    const ctorClass = (k: KDecl): KClass | null => {
        if (k.d.kind !== "ctor") return null;
        const c = k.f.o.classes.find((x) => x.ctors.includes(k.d));
        return c ? (classOfDecl.get(c) ?? null) : null;
    };

    const unitOf = (k: KDecl): Unit | undefined => k.f.g.unitByNode.get(k.d.node);
    /** A primary constructor's unit is its class's. */
    const ctorUnit = (k: KDecl, cls: KClass): Unit | undefined => (k.d.node === cls.d.node || k.f.t.type[k.d.node] === "primary_constructor" ? unitOf(cls) : unitOf(k));

    /** An annotation no file read declares may be a DSL marker. */
    const mayMark = (a: string): boolean => dslMarkers.has(a) || !annotationClasses.has(a);

    const scope = createFileScope(tables);
    const mpp = createMpp(tables, ctorClass);
    return {
        ...scope,
        ...mpp,
        fileOf: (g: RulesFile) => kfiles.get(g),
        casters,
        classOf: (d: ClassDecl) => classOfDecl.get(d),
        classAt,
        ctorClass,
        unitOf,
        ctorUnit,
        mayMark,
    };
};
