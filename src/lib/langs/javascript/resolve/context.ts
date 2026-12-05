import type { Unit } from "../../../engine/pack.ts";
import type { Binding, FileFacts, ImportEntry } from "../facts/file-facts.ts";
import type { PathMapping } from "./paths.ts";
import type { Val } from "./values.ts";

export type LinkerConfig = {
    /** tsconfig `paths` that apply to a file, targets already joined to `baseUrl` and made repo-relative. */
    paths: (from: string) => readonly PathMapping[];
    /** The file a bare import stands for in this repository, or null. */
    builtin: (spec: string) => string | null;
    /** The first of an import's candidates the read tier found, null when none was there; undefined when it didn't follow the import. */
    answered?: (from: string, spec: string) => string | null | undefined;
    /** Whether a path is there, as far as the reads went: undefined when never asked. Without it, every file read stands for the repository. */
    exists?: (path: string) => boolean | undefined;
};

/** How a site uses a member: reads it, writes it (`x.a = v`), both (`x.a += v`, `x.a++`), or removes it (`delete x.a`). */
export type Access = "read" | "write" | "update" | "delete";

/** A member's lookup: the declarations it names, its value, and whether it exists (unknown when the object may hold more). */
export type MemberHit = { units: Unit[]; next: Val; found: "yes" | "no" | "unknown"; why?: string };

/** Where an import leads: a file read, else nowhere, a package (`external`) or a missing module. */
export type Target = { path?: string; external?: boolean };

export type Context = {
    byPath: ReadonlyMap<string, FileFacts>;
    resolveModule: (from: string, spec: string) => Target;
    /** What `import("m")` names in a type. */
    typeImport: (from: string, spec: string) => Val;
    importVal: (f: FileFacts, entry: ImportEntry) => Val;
    moduleVal: (path: string) => Val;
    exportVal: (path: string, name: string) => Val | null;
    bindingVal: (f: FileFacts, b: Binding) => Val;
    evalExpr: (f: FileFacts, n: number) => Val;
    receiverVal: (f: FileFacts, obj: number) => Val;
    thisVal: (f: FileFacts, node: number) => Val;
    typeVal: (f: FileFacts, n: number) => Val;
    docTypeVal: (f: FileFacts, type: string, at: number) => Val;
    memberOf: (v: Val, name: string, access?: Access) => MemberHit;
};
