import type { RulesFile } from "../../engine/rule-table.ts";
import type { Flat } from "../../engine/syntax.ts";
import type { Call } from "./nodes.ts";
import type { ClassDecl, Decl, Outline } from "./outline.ts";

export type KFile = { g: RulesFile; t: Flat; path: string; o: Outline; doubt: boolean; unhides: boolean };
export type KClass = { f: KFile; d: ClassDecl; fqn: string };
export type KDecl = { f: KFile; d: Decl };

/** Where a name is looked up; `viaThis` when a member is reached through `this` (an implicit receiver, `this.`). */
export type At = { f: KFile; n: number; viaThis: boolean };

/** What a value is known to be: a class read, a type of the default imports or of a known library, or a type parameter. */
export type Ty = { k: "class"; c: KClass; nullable: boolean } | { k: "std"; name: string; nullable: boolean } | { k: "lib"; name: string; nullable: boolean } | { k: "param"; nullable: boolean };

export type Verdict = "sure" | "maybe" | "no";

/**
 * A level of a lookup. `unknown`: more may hide there. `hidden`: candidates whose visibility is unknown, one that may
 * apply stops the lookup. `weak`: something the reads can't judge may apply (a property's `invoke`), so only a
 * candidate that surely applies wins. `fit`: how surely each candidate's receiver takes the call's.
 */
export type Level = { cands: KDecl[]; unknown?: boolean; hidden?: KDecl[]; weak?: boolean; fit?: Map<Decl, Verdict> };

/** An implicit receiver of the code at a node: its type, or "unknown" when nobody wrote it down. */
export type Frame = { kind: "lambda" | "ext" | "class" | "companion"; ty: Ty | "unknown"; node: number };

export type Callee = { kind: "decl"; decl: KDecl } | { kind: "std"; name: string; receiver: number };

/** `cls`: a constructor's class. */
export type Resolved = { decl: KDecl; cls?: KClass };

/**
 * The resolver's queries that call one another in a cycle (a lambda's receiver needs its call resolved, a call the
 * receivers around it). A factory may store these but never call them while it is built (`program.ts`).
 */
export type Core = {
    framesAt: (f: KFile, n: number) => Frame[];
    typeOf: (f: KFile, e: number) => Ty | null;
    resolveCall: (f: KFile, call: Call) => Resolved | null;
    calleeOf: (f: KFile, call: Call) => Callee | "unknown";
    qualifierClass: (f: KFile, recv: number) => KClass | null | "unknown";
    companionInvokes: (c: KClass, at: At) => boolean;
    mayCast: (f: KFile, n: number, name: string) => boolean;
    thisMayCast: (f: KFile, n: number) => boolean;
};
