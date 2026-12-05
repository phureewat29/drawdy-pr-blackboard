import { docStartOf, uniqueId } from "../../../engine/rule-table.ts";
import { hasToken, lineOf, type Flat } from "../../../engine/syntax.ts";
import type { Unit, UnitKind } from "../../../engine/pack.ts";

const OVERLOADABLE = new Set(["function_declaration", "generator_function_declaration", "function_signature", "method_definition", "method_signature", "abstract_method_signature"]);

/** Overload signatures and their implementation are one unit; accessors are not overloads. */
const overloadable = (t: Flat, n: number) => OVERLOADABLE.has(t.type[n]) && !hasToken(t, n, "get") && !hasToken(t, n, "set");

export type AddUnit = ReturnType<typeof createUnitList>["addUnit"];

export const createUnitList = (path: string, t: Flat) => {
    const units: Unit[] = [];
    const ids = new Set<string>();

    /** Adds a declaration's unit, from `outer`'s start, or grows the last unit in place when the declaration overloads it. */
    const addUnit = (node: number, outer: number, nameNode: number, name: string, qname: string, kind: UnitKind, parent: Unit | undefined, valueNode = -1): Unit => {
        const start = t.start[outer];
        // A decorated class member starts at its first decorator and ends with itself.
        const end = Math.max(t.end[outer], t.end[node]);
        const last = units[units.length - 1];
        if (last && last.name === name && last.parent === parent?.id && last.kind === kind && (kind === "function" || kind === "method") && overloadable(t, last.node) && overloadable(t, node)) {
            last.end = end;
            last.endLine = lineOf(t, Math.max(last.start, end - 1));
            last.node = node;
            last.valueNode = valueNode >= 0 ? valueNode : last.valueNode;
            return last;
        }
        const nameStart = nameNode >= 0 ? t.start[nameNode] : start;
        const nameLine = lineOf(t, nameStart);
        const u: Unit = {
            id: uniqueId(ids, path, nameLine, name),
            path,
            name,
            qname,
            kind,
            start,
            end,
            startLine: lineOf(t, start),
            endLine: lineOf(t, Math.max(start, end - 1)),
            nameLine,
            docLine: lineOf(t, docStartOf(t, outer)),
            nameStart,
            ...(parent ? { parent: parent.id } : {}),
            node,
            valueNode,
        };
        units.push(u);
        return u;
    };

    return { units, addUnit };
};
