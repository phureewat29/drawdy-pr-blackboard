import { dirOf, foldersUp, inDir } from "../../core/paths.ts";
import { stripComments } from "../../core/text.ts";
import type { ModuleFiles } from "../../engine/pack.ts";
import { ignored } from "./build.ts";

export const isTest = (path: string): boolean => path.endsWith("_test.go");

/** The go.mod files above a path, nearest first. */
export const goModsAbove = (path: string): string[] => foldersUp(dirOf(path)).map((d) => inDir(d, "go.mod"));

const clauseOf = (text: string): string | null => /^\s*package\s+([A-Za-z_]\w*)/m.exec(stripComments(text))?.[1] ?? null;

/**
 * The package an import path names: its folder under the nearest go.mod. Never a test file, a file no build holds or
 * a `package main`; none when the files left disagree on the package name.
 */
export const goModuleFiles: ModuleFiles = (from, spec, _level, ctx) => {
    const nearestMod = (path: string) => goModsAbove(path).find((m) => ctx.text(m) !== undefined);
    const mod = nearestMod(from);
    const text = mod === undefined ? undefined : ctx.text(mod);
    const modulePath = text === undefined ? undefined : /^\s*module\s+("?)([^\s"]+)\1/m.exec(text)?.[2];
    if (mod === undefined || modulePath === undefined || (spec !== modulePath && !spec.startsWith(`${modulePath}/`))) return [];
    const dir = [dirOf(mod), spec.slice(modulePath.length).replace(/^\//, "")].filter((x) => x).join("/");
    // A folder under a go.mod of its own is another module, which this one may take at another version.
    const files = [...ctx.known].filter((p) => p.endsWith(".go") && !isTest(p) && dirOf(p) === dir && nearestMod(p) === mod);
    const kept = files.filter((p) => {
        const body = ctx.text(p);
        return body === undefined || !ignored(p, body);
    });
    const names = new Set(kept.map((p) => clauseOf(ctx.text(p) ?? "")));
    return names.size === 1 && !names.has("main") && !names.has(null) ? kept : [];
};
