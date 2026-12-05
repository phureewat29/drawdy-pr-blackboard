import type { Flat } from "../../engine/syntax.ts";
import type { Unit } from "../../engine/pack.ts";
import type { Dir, Mod, Outline } from "./outline.ts";

export type File = { units: ReadonlyMap<number, Unit>; path: string; t: Flat; o: Outline };

export type ReadModule = { file: File; mod: Mod };

/** Read from the used module's quotes: the directives they make, in order (each `named`), and the names their aliases bind. */
export type Injected = { dirs: readonly Dir[]; aliases: ReadonlySet<string> };

/** `fun`: in one of the module's functions, not its body. */
export type Ctx = { mod: Mod | null; fun: boolean };
