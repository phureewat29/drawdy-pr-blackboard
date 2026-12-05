import { describe, expect, it } from "@jest/globals";
import { dirOf } from "../../core/paths.ts";
import { tsconfigs } from "./tsconfig.ts";

describe("tsconfigs", () => {
    it("gives a file the `paths` of the nearest config above it, joined to its `baseUrl`, and the typings a config names one by one", async () => {
        const repo: Record<string, string> = {
            "tsconfig.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "@lib/*": ["lib/*"] } }, "files": ["types/env.d.ts"], "include": ["src/**/*", "types/global.d.ts"] }',
        };
        const asked: string[] = [];
        const configs = tsconfigs(async (path) => {
            asked.push(path);
            return repo[path] ?? null;
        });
        await configs.mappingsFor("src");
        const paths = await configs.settle();
        expect(paths("src/app.ts")).toEqual([{ pattern: "@lib/*", targets: ["lib/*"] }]);
        expect(asked).toEqual(["src/tsconfig.json", "src/jsconfig.json", "tsconfig.json"]);
        expect([...configs.typings].sort()).toEqual(["types/env.d.ts", "types/global.d.ts"]);
    });

    // tsc reports a root of no object and reads the file as a config of no options: the one above it doesn't answer.
    it.each(["null", "5", '"x"', "true", "[]"])("reads a config of JSON that is no object (%s) as one with no `paths`", async (json) => {
        const repo: Record<string, string> = {
            "src/tsconfig.json": json,
            "tsconfig.json": '{ "compilerOptions": { "paths": { "@lib/*": ["lib/*"] } } }',
        };
        const configs = tsconfigs(async (path) => repo[path] ?? null);
        await configs.mappingsFor("src");
        const paths = await configs.settle();
        expect(paths("src/app.ts")).toEqual([]);
    });

    it("reads a config that doesn't parse as no config, the nearest above it answering", async () => {
        const repo: Record<string, string> = {
            "src/tsconfig.json": "{ <<<",
            "tsconfig.json": '{ "compilerOptions": { "paths": { "@lib/*": ["lib/*"] } } }',
        };
        const configs = tsconfigs(async (path) => repo[path] ?? null);
        await configs.mappingsFor("src");
        const paths = await configs.settle();
        expect(paths("src/app.ts")).toEqual([{ pattern: "@lib/*", targets: ["lib/*"] }]);
    });

    // tsc reports these and drops the value: a pattern whose targets are no array, a target that is no string, a `baseUrl` that is no string (the inherited one with it).
    it.each([
        ["a pattern mapped to a string", '{ "compilerOptions": { "paths": { "@/*": "./app/*", "@ui/*": ["./ui/*"] } } }', [{ pattern: "@ui/*", targets: ["src/ui/*"] }]],
        ["a target that is a number", '{ "compilerOptions": { "paths": { "@/*": [5, "./app/*"] } } }', [{ pattern: "@/*", targets: ["src/app/*"] }]],
        ["paths that are a string", '{ "compilerOptions": { "paths": "x" } }', []],
        ["a baseUrl that is a number", '{ "compilerOptions": { "baseUrl": 5, "paths": { "@/*": ["./app/*"] } } }', [{ pattern: "@/*", targets: ["src/app/*"] }]],
        ["a baseUrl that is a number, over an inherited one", '{ "extends": "../tsconfig.json", "compilerOptions": { "baseUrl": 5 } }', [{ pattern: "@lib/*", targets: ["lib/*"] }]],
        ["compilerOptions that are a number", '{ "extends": "../tsconfig.json", "compilerOptions": 5 }', [{ pattern: "@lib/*", targets: ["base/lib/*"] }]],
    ])("skips what tsc skips in a config with %s", async (_, json, expected) => {
        const repo: Record<string, string> = {
            "src/tsconfig.json": json,
            "tsconfig.json": '{ "compilerOptions": { "baseUrl": "./base", "paths": { "@lib/*": ["lib/*"] } } }',
        };
        const configs = tsconfigs(async (path) => repo[path] ?? null);
        await configs.mappingsFor("src");
        const paths = await configs.settle();
        expect(paths("src/app.ts")).toEqual(expected);
    });

    // tsc reports a cycle of `extends` and builds with the configs up to the one that repeats: each side of a cycle reads the other's own options under its own.
    it.each([
        ["a config that extends itself", { "tsconfig.json": '{ "extends": "./tsconfig.json", "compilerOptions": { "paths": { "@x/*": ["x/*"] } } }' }, { "app.ts": [{ pattern: "@x/*", targets: ["x/*"] }] }],
        [
            "two configs that extend each other",
            {
                "tsconfig.json": '{ "extends": "./src/tsconfig.json", "compilerOptions": { "baseUrl": "./r", "paths": { "@x/*": ["x/*"] } } }',
                "src/tsconfig.json": '{ "extends": "../tsconfig.json", "compilerOptions": { "baseUrl": "./s" } }',
            },
            { "app.ts": [{ pattern: "@x/*", targets: ["r/x/*"] }], "src/app.ts": [{ pattern: "@x/*", targets: ["src/s/x/*"] }] },
        ],
    ])("reads %s once round, as tsc does", async (_, repo: Record<string, string>, expected: Record<string, unknown>) => {
        const configs = tsconfigs(async (path) => repo[path] ?? null);
        await Promise.all(Object.keys(expected).map((file) => configs.mappingsFor(dirOf(file))));
        const paths = await configs.settle();
        expect(Object.fromEntries(Object.keys(expected).map((file) => [file, paths(file)]))).toEqual(expected);
    });

    // Each config follows its own chain four deep, so a config deep in another's chain answers the same whichever directory is asked first.
    it.each([
        ["the root first", ["", "a"]],
        ["the deeper directory first", ["a", ""]],
    ])("reads a chain of five `extends` the same with %s", async (_, order: string[]) => {
        const repo: Record<string, string> = {
            "tsconfig.json": '{ "extends": "./a/tsconfig.json" }',
            "a/tsconfig.json": '{ "extends": "../b.json" }',
            "b.json": '{ "extends": "./c.json" }',
            "c.json": '{ "extends": "./d.json" }',
            "d.json": '{ "extends": "./e.json" }',
            "e.json": '{ "compilerOptions": { "paths": { "@e/*": ["e/*"] } } }',
        };
        const configs = tsconfigs(async (path) => repo[path] ?? null);
        for (const dir of order) await configs.mappingsFor(dir);
        const paths = await configs.settle();
        expect({ root: paths("app.ts"), a: paths("a/app.ts") }).toEqual({ root: [], a: [{ pattern: "@e/*", targets: ["e/*"] }] });
    });

    // A path above the repository's root is outside it, where no file the board reads is: a config, a `baseUrl`, a target or a typing there names nothing here.
    it.each([
        ["an `extends`", { "tsconfig.json": '{ "extends": "../base.json" }', "base.json": '{ "compilerOptions": { "paths": { "@x/*": ["x/*"] } } }' }, [], []],
        ["a `baseUrl`", { "tsconfig.json": '{ "compilerOptions": { "baseUrl": "..", "paths": { "@x/*": ["x/*"] } } }' }, [{ pattern: "@x/*", targets: [] }], []],
        ["a target", { "tsconfig.json": '{ "compilerOptions": { "paths": { "@x/*": ["../x/*", "./y/*"] } } }' }, [{ pattern: "@x/*", targets: ["y/*"] }], []],
        ["a typing", { "tsconfig.json": '{ "files": ["../types/env.d.ts", "types/a.d.ts"] }' }, [], ["types/a.d.ts"]],
    ])("reads %s above the root as none", async (_, repo: Record<string, string>, mappings: unknown[], typings: string[]) => {
        const configs = tsconfigs(async (path) => repo[path] ?? null);
        await configs.mappingsFor("");
        const paths = await configs.settle();
        expect({ mappings: paths("app.ts"), typings: [...configs.typings].sort() }).toEqual({ mappings, typings });
    });

    // tsc sets `paths` of no object (null, or the wrong type) to nothing, which still replaces the inherited ones.
    it.each(["null", "false", "0", '""', "true", "5", '"x"'])("drops the inherited `paths` under `paths` of %s, as tsc does", async (value) => {
        const repo: Record<string, string> = {
            "src/tsconfig.json": `{ "extends": "../tsconfig.json", "compilerOptions": { "paths": ${value} } }`,
            "tsconfig.json": '{ "compilerOptions": { "baseUrl": "./base", "paths": { "@lib/*": ["lib/*"] } } }',
        };
        const configs = tsconfigs(async (path) => repo[path] ?? null);
        await configs.mappingsFor("src");
        const paths = await configs.settle();
        expect(paths("src/app.ts")).toEqual([]);
    });
});
