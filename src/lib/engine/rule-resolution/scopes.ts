import { scopesOut, type RulesBinding, type RulesFile, type RulesScope } from "../rule-table.ts";
import { takeWhile } from "../../../vendor/es-toolkit.ts";

/** A Go or Rust local is seen only after its statement. */
export const seenAt = (named: RulesBinding[] | undefined, at: number): RulesBinding[] | undefined => (named?.some((b) => b.from !== undefined) ? named.filter((b) => b.from === undefined || b.from <= at) : named);

/** Null for none or several. A class body is seen only by the code right in it. */
export const bindingAt = (scope: RulesScope, name: string, at: number): RulesBinding | null => {
    const bs = scopesOut(scope)
        .filter((s) => s.kind !== "class" || s === scope)
        .map((s) => seenAt(s.names.get(name), at))
        .find((named) => named && named.length > 0);
    return bs?.length === 1 ? bs[0] : null;
};

/** A type no declaration read stands for, named inside its module (Rust): the module scope and the name; null where a scope inside binds the name. */
export const moduleNameKey = (f: RulesFile, scope: RulesScope, name: string): string | null => {
    const chain = scopesOut(scope);
    const module = chain.find((s) => s.kind === "module");
    if (!module || takeWhile(chain, (s) => s !== module).some((s) => s.names.has(name))) return null;
    return `${f.path}#${module.id}#${name}`;
};
