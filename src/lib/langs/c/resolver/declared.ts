import type { RulesFile } from "../../../engine/rule-table.ts";
import { child } from "../../../engine/syntax.ts";
import type { Unit } from "../../../engine/pack.ts";
import { memoize } from "../../../../vendor/es-toolkit.ts";
import { definitionShapes, type Decl } from "../decls.ts";
import { emptyWrites, mayWrite, tokens, useWrites, type Writes } from "../expand.ts";
import { spansOutside } from "../preproc.ts";
import type { Reads } from "./reads.ts";
import { textDefines } from "./text-defines.ts";
import type { Key, TuFile, Tus } from "./tu.ts";

export type Found = { decl: Decl; path: string; key: Key; file: TuFile };

export type Declared = ReturnType<typeof createDeclared>;

export const createDeclared = (r: Reads, tus: Tus) => {
    const { byPath, text, pre, decls, wordsOf } = r;

    /** The bodies of a file's function definitions the parser read whole. */
    const bodiesRead = (f: RulesFile): { start: number; end: number }[] =>
        decls(f).definitions.flatMap((def) => {
            const body = child(f.flat, def, "body");
            return body >= 0 && f.unitByNode.has(def) ? [{ start: f.flat.start[body], end: f.flat.end[body] }] : [];
        });
    /** The bodies the parser couldn't read whole, where errors may swallow a declaration. */
    const bodiesBroken = (f: RulesFile): number[] => decls(f).brokenBodies.filter((fn) => !f.unitByNode.has(fn));

    const fileScope = (path: string): [number, number][] => {
        const f = byPath.get(path);
        const skip = [...pre(path).directives, ...(f ? bodiesRead(f) : [])].sort((a, b) => a.start - b.start);
        return spansOutside(skip, 0, (text(path) ?? "").length);
    };
    /** The names the macros used at a file's scope may write: a definition a macro writes (`STUB(foo, get)`) is none the tree shows. */
    const fileWrites = memoize((path: string): Writes => {
        const body = text(path) ?? "";
        const out = emptyWrites();
        fileScope(path).forEach(([from, to]) => {
            const toks = tokens(body, from, to);
            toks.forEach((_, i) => useWrites(toks, i, tus.reachAll, out));
        });
        return out;
    });

    const textDefined = memoize((path: string) => textDefines(text(path) ?? "", pre(path).directives, tus.reachAll));

    const inDoubt = (path: string, name: string): boolean => {
        const f = byPath.get(path);
        // Read as text alone (`.def`, `.inc`, or a file the parser couldn't read): any mention may declare it.
        if (!f) return wordsOf(path).has(name);
        if (decls(f).doubtful.has(name) || mayWrite(fileWrites(path), name)) return true;
        const mentions = new RegExp(`(?<![\\w$])${name}(?![\\w$])`);
        return bodiesBroken(f).some((fn) => mentions.test(f.flat.text.slice(f.flat.start[fn], f.flat.end[fn])));
    };

    const mayDefine = (f: RulesFile, name: string): boolean => {
        if (decls(f).defShaped.has(name) || mayWrite(fileWrites(f.path), name)) return true;
        return bodiesBroken(f).some((fn) => definitionShapes(f.flat.text, f.flat.start[fn], f.flat.end[fn]).includes(name));
    };

    /** Whether a header of a unit read as text alone mentions a name in its code: it declares it there, though the tree can't say how. */
    const mentionedInText = (path: string, name: string): boolean => tus.tuOf(path).files.some((x) => !byPath.has(x.path) && wordsOf(x.path).has(name));

    /** `doubt`: a file of the unit may declare the name in a way the reads don't show. */
    const declsIn = memoize((path: string) =>
        memoize((name: string): { found: Found[]; doubt: boolean } => {
            const own: TuFile = { path, key: [], includes: [] };
            const files = [own, ...tus.tuOf(path).files];
            const found = files.flatMap((file) => {
                const f = byPath.get(file.path);
                return (f ? (decls(f).byName.get(name) ?? []) : []).map((decl): Found => ({ decl, path: file.path, key: [...file.key, decl.at], file }));
            });
            return { found, doubt: files.some((file) => inDoubt(file.path, name)) };
        }),
    );
    const tuDecls = (path: string, name: string) => declsIn(path)(name);

    const unitOf = (path: string, d: Decl): Unit | undefined => (d.def >= 0 ? byPath.get(path)?.unitByNode.get(d.def) : undefined);

    return { textDefined, mayDefine, mentionedInText, tuDecls, unitOf };
};
