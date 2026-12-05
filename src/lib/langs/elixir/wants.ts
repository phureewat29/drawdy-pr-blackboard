/**
 * By convention `MyApp.HTTPClient` lives in `<root>/my_app/http_client.ex`; nothing enforces it, so a module is
 * linked only once a file read defines it (`resolver.ts`). Only modules of the namespaces the files read define are
 * asked for, not the standard library's or a dependency's.
 */

import type { RulesFile } from "../../engine/rule-table.ts";
import type { ModuleContext } from "../../engine/pack.ts";
import { child, nodesWhere, type Flat } from "../../engine/syntax.ts";
import { firstPart, lastPart } from "../../core/text.ts";
import { underscore } from "./names.ts";
import { nameOf, option, segmentsOf } from "./nodes.ts";
import { outline } from "./outline.ts";
import { mixFolders, mixOf } from "./mix.ts";
import { uniq } from "../../../vendor/es-toolkit.ts";

/** The `lib/` beside the `test/` a file sits in, else the nearest above it. */
const libOf = (parts: readonly string[]): string | null => {
    const test = parts.indexOf("test");
    if (test >= 0) return [...parts.slice(0, test), "lib", ""].join("/");
    const lib = parts.length < 2 ? -1 : parts.lastIndexOf("lib", parts.length - 2);
    return lib >= 0 ? [...parts.slice(0, lib + 1), ""].join("/") : null;
};

/** In a repository of several apps (`lib/<app>/lib/`, `apps/<app>/lib/`), also the app named for the module's first part. */
const rootsOf = (path: string, first: string): string[] => {
    const root = libOf(path.split("/"));
    if (root === null) return [];
    const app = /(^|\/)[^/]+\/lib\/$/.test(root) ? root.replace(/[^/]+\/lib\/$/, `${underscore(first)}/lib/`) : root;
    return uniq([root, app]);
};

/** `M` in `M.f(…)`, a `defdelegate`'s `to:`. */
const calledModule = (t: Flat, n: number): string[] | null => {
    const target = child(t, n, "target");
    if (target >= 0 && t.type[target] === "dot") return segmentsOf(t, child(t, target, "left"));
    return nameOf(t, n) === "defdelegate" ? segmentsOf(t, option(t, n, "to")) : null;
};

/** Asked again after each round of reads. */
export const elixirWants = (files: readonly RulesFile[], ctx: ModuleContext, changed: (path: string) => boolean): string[] => {
    const pathOf = new Map(
        files.flatMap((f) => {
            const o = outline(f.flat);
            return o.mods.flatMap((m) => {
                const name = o.fullName(m);
                return name ? [[name, f.path] as const] : [];
            });
        })
    );
    const defined = new Set(pathOf.keys());
    const spaces = new Set([...defined].map(firstPart));
    const mine = files.filter((f) => changed(f.path));

    /** A module whose file is missing may be defined inside its parent's: that one is tried next. */
    const candidates = (path: string, mod: string): string[] => {
        const roots = rootsOf(path, firstPart(mod));
        const ask = (segs: readonly string[]): string[] => {
            if (segs.length === 0) return [];
            const maybe = roots.map((r) => `${r}${underscore(segs.join("."))}.ex`).filter((p) => ctx.exists(p) !== false);
            return maybe.length > 0 ? maybe : ask(segs.slice(0, -1));
        };
        return ask(mod.split("."));
    };

    const wantedBy = (f: RulesFile): string[] => {
        const t = f.flat;
        const o = outline(t);
        const want = (written: string | null): string[] => {
            // A name marked after a `use` (`?MyApp.X`) is asked for as written: the resolver decides.
            const mod = written?.replace(/^\?/, "") ?? null;
            return !mod || defined.has(mod) || !spaces.has(firstPart(mod)) ? [] : candidates(f.path, mod);
        };
        const called = nodesWhere(t, (n) => t.type[n] === "call").flatMap((n) => {
            const segs = calledModule(t, n);
            return segs ? want(o.moduleName(segs, o.visible(n, t.start[n]), n)) : [];
        });
        const imported = o.dirs.filter((d) => d.kind === "import" || d.kind === "use").flatMap((d) => want(o.targetOf(d)));
        // `use MyApp.DataCase`: a case template, by convention in `test/support/data_case.ex`.
        const parts = f.path.split("/");
        const test = parts.indexOf("test");
        const templates = o.dirs.flatMap((d) => {
            const mod = d.kind === "use" ? o.targetOf(d) : null;
            if (!mod || test < 0 || defined.has(mod) || !spaces.has(firstPart(mod))) return [];
            const path = [...parts.slice(0, test), "test", "support", `${underscore(lastPart(mod))}.ex`].join("/");
            return ctx.exists(path) !== false ? [path] : [];
        });
        return [...called, ...imported, ...templates];
    };

    // The `mix.exs` of each changed file and of each case template one uses, where `projectOf` looks.
    const known = new Set(ctx.known);
    const there = (dir: string) => known.has(mixOf(dir)) || ctx.exists(mixOf(dir));
    const looked = new Set(
        mine.flatMap((f) => {
            const o = outline(f.flat);
            return [f.path, ...o.dirs.flatMap((d) => (d.kind === "use" ? (pathOf.get(o.targetOf(d) ?? "") ?? []) : []))];
        })
    );
    const mixes = [...looked].flatMap((path) => {
        const { order, first } = mixFolders(path);
        const asked = order.slice(0, first).some((d) => there(d) !== false) ? order.slice(0, first) : order;
        const found = asked.findIndex((d) => there(d) === true);
        return (found < 0 ? asked : asked.slice(0, found)).filter((d) => there(d) === undefined).map(mixOf);
    });
    return uniq([...mine.flatMap(wantedBy), ...mixes]);
};
