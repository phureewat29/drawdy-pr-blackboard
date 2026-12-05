import { uniq } from "../../../../vendor/es-toolkit.ts";
import { firstResult } from "../../../core/lists.ts";
import { child, type Flat } from "../../../engine/syntax.ts";
import type { ExportEntry, FileFacts, ImportEntry } from "../facts/file-facts.ts";
import { unwrap } from "../facts/nodes.ts";
import { bindingOf, NS, TYPE, VALUE } from "../facts/bindings.ts";
import type { Context } from "./context.ts";
import { external, namespace, NONE, unknown, type Val } from "./values.ts";

type NamedExport = Exclude<ExportEntry, { kind: "star" }>;

/** `a` or `a.b.c`: a name TypeScript resolves as an entity. */
const entityName = (t: Flat, n: number): boolean => t.type[n] === "identifier" || (t.type[n] === "member_expression" && t.type[child(t, n, "property")] === "property_identifier" && entityName(t, child(t, n, "object")));

export const createExports = ({ byPath, resolveModule, bindingVal, evalExpr, memberOf }: Context) => {
    const importVal = (f: FileFacts, entry: ImportEntry): Val => {
        const target = resolveModule(f.path, entry.spec);
        if (!target.path) return target.external ? external(`package '${entry.spec}'`) : unknown(`missing module '${entry.spec}'`);
        if (entry.imported === "*") return namespace(target.path);
        if (entry.imported === "=") return moduleVal(target.path);
        const v = exportVal(target.path, entry.imported);
        if (v) return v;
        return entry.imported === "default" ? moduleVal(target.path) : NONE;
    };

    /** What `require(path)` returns: module.exports, else the namespace with the default export's members (CommonJS interop). */
    const moduleVal = (path: string): Val => {
        const f = byPath.get(path);
        if (!f) return unknown(`unread module ${path}`);
        if (f.moduleExports >= 0) return evalExpr(f, f.moduleExports);
        const ns = namespace(path);
        if (!f.exports.some((e) => e.kind !== "star" && e.name === "default")) return ns;
        const d = exportVal(path, "default");
        return d && !d.unknown ? { ...ns, shapes: d.shapes, units: [] } : ns;
    };

    /** Through re-exports, `export *` and module.exports; null when the module has no such export. */
    const exportVal = (path: string, name: string): Val | null => exportFrom(path, name, new Set());

    /** `seen`: the exports asked for on the way here, so a cycle of re-exports names nothing. */
    const exportFrom = (path: string, name: string, seen: Set<string>): Val | null => {
        const key = `${path}\0${name}`;
        if (seen.has(key)) return null;
        seen.add(key);
        const f = byPath.get(path);
        if (!f) return unknown(`unread module ${path}`);
        const own = f.exports.find((e): e is NamedExport => e.kind !== "star" && e.name === name);
        if (own) return namedExport(f, own, seen);
        const starred = name === "default" ? null : starExport(f, name, seen);
        if (starred) return starred;
        if (f.moduleExports < 0) return null;
        const m = memberOf(evalExpr(f, f.moduleExports), name);
        if (m.found === "no") return null;
        return { ...m.next, units: m.next.unknown ? m.units : uniq([...m.units, ...m.next.units]) };
    };

    const namedExport = (f: FileFacts, e: NamedExport, seen: Set<string>): Val => {
        switch (e.kind) {
            case "local": {
                const b = bindingOf(f.module, e.local, VALUE | TYPE | NS);
                return b ? bindingVal(f, b) : NONE;
            }
            case "expr": {
                // `export default <expression>` is the statement's own unit, as TypeScript's definition of the default export is; but
                // `export default a.b` exports what a.b names, which TypeScript takes the default export to stand for.
                const v = evalExpr(f, e.value);
                const own = f.units.find((u) => u.name === "default" && !u.parent && u.node === f.flat.parent[e.value]);
                return own && !entityName(f.flat, unwrap(f.flat, e.value)) ? { ...v, units: [own] } : v;
            }
            case "reexport": {
                const target = resolveModule(f.path, e.spec);
                return target.path ? (exportFrom(target.path, e.imported, seen) ?? NONE) : unknown(`re-export from external '${e.spec}'`);
            }
            case "namespace": {
                const target = resolveModule(f.path, e.spec);
                return target.path ? namespace(target.path) : unknown(`external '${e.spec}'`);
            }
            case "unit":
                return { units: [e.unit], shapes: [] };
        }
    };

    /** The first `export *` that knows the name. */
    const starExport = (f: FileFacts, name: string, seen: Set<string>): Val | null =>
        firstResult(f.exports, (e) => {
            if (e.kind !== "star") return undefined;
            const target = resolveModule(f.path, e.spec);
            const v = target.path ? exportFrom(target.path, name, seen) : null;
            return v && (v.units.length > 0 || v.shapes.length > 0 || v.module || !v.unknown) ? v : undefined;
        }) ?? null;

    return { importVal, moduleVal, exportVal };
};
