import type { Binding, Scope } from "./file-facts.ts";

/** What a name means, as flags: an import may be any of them. */
export const VALUE = 1;
export const TYPE = 2;
export const NS = 4;
export const ANY = VALUE | TYPE | NS;

export const bindingOf = (scope: Scope | null, name: string, meaning: number): Binding | null =>
    scope ? (scope.bindings.get(name)?.find((x) => x.meaning & meaning) ?? bindingOf(scope.parent, name, meaning)) : null;
