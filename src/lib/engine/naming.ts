import type { Naming, UnitKind } from "./pack.ts";

/** `Server.Start()` where the language names a method by its type: a package has many a `then()`. */
export const cardNameOf = (decl: { name: string; kind: UnitKind; parent?: string }, naming?: Naming): string => {
    const member = naming?.member;
    switch (decl.kind) {
        case "function":
        case "method":
            return decl.kind === "method" && member && decl.parent ? `${decl.parent.split("::").pop()}${member}${decl.name}()` : `${decl.name}()`;
        case "class":
            return `${naming?.container ?? "class"} ${decl.name}`;
        case "type":
            return `type ${decl.name}`;
        case "namespace":
            return `namespace ${decl.name}`;
        case "value":
            return decl.name;
    }
};
