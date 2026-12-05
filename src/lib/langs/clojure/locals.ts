/** Innermost first. */
type Locals = { name: string; next: Locals } | null;

/** `hidden`: inside a form whose head may be a macro; `shown`: one the code shows (a var's name it calls), not a head made unknown by what the files can't show; `top`: the top-level form's index. */
export type Cx = { locals: Locals; hidden: boolean; shown: boolean; top: number };

const holds = (l: Locals, name: string): boolean => l !== null && (l.name === name || holds(l.next, name));

export const isLocal = (cx: Cx, name: string): boolean => holds(cx.locals, name);

/** The last name is innermost. */
export const withLocals = (cx: Cx, names: readonly string[]): Cx => ({ ...cx, locals: names.reduce<Locals>((next, name) => ({ name, next }), cx.locals) });

export const inMacro = (cx: Cx): Cx => ({ ...cx, hidden: true });

export const inShownMacro = (cx: Cx): Cx => ({ ...cx, hidden: true, shown: true });
