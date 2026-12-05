/** A node met again while its own value is being computed is unknown, so the order things are evaluated in is part of the result: keep it. */

import { cycleScope } from "../../../core/memo.ts";
import type { FileFacts } from "../facts/file-facts.ts";
import { createBindings } from "./bindings.ts";
import type { Context, LinkerConfig } from "./context.ts";
import { createExports } from "./exports.ts";
import { createExpressions } from "./expressions.ts";
import { createMembers } from "./members.ts";
import { createModules } from "./modules.ts";
import { createReceivers } from "./receivers.ts";
import { createWrittenTypes } from "./written-types.ts";

export const createEvaluator = (files: readonly FileFacts[], config: LinkerConfig): Context => {
    const byPath = new Map(files.map((f) => [f.path, f]));
    const { resolveModule, typeImport } = createModules(byPath, config);
    // bindingVal, evalExpr and typeVal read one another across a cycle.
    const memos = cycleScope();
    // The parts below reach each other through `ctx`: while a part is made it may only store these functions, never call them.
    const ctx: Context = {
        byPath,
        resolveModule,
        typeImport,
        importVal: (f, entry) => importVal(f, entry),
        moduleVal: (path) => moduleVal(path),
        exportVal: (path, name) => exportVal(path, name),
        bindingVal: (f, b) => bindingVal(f, b),
        evalExpr: (f, n) => evalExpr(f, n),
        receiverVal: (f, obj) => receiverVal(f, obj),
        thisVal: (f, node) => thisVal(f, node),
        typeVal: (f, n) => typeVal(f, n),
        docTypeVal: (f, type, at) => docTypeVal(f, type, at),
        memberOf: (v, name, access) => memberOf(v, name, access),
    };
    const { importVal, moduleVal, exportVal } = createExports(ctx);
    const { bindingVal } = createBindings(ctx, memos);
    const { evalExpr } = createExpressions(ctx, memos);
    const { receiverVal, thisVal } = createReceivers(ctx);
    const { typeVal, docTypeVal } = createWrittenTypes(ctx, memos);
    const { memberOf } = createMembers(ctx);
    return ctx;
};
