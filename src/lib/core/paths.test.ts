import { describe, expect, it } from "@jest/globals";
import { dirOf, extensionOf, fileName, foldersUp, inDir, normalize } from "./paths.ts";

describe("a repository path", () => {
    it.each([
        ["src/lib/a.ts", "src/lib", "a.ts"],
        ["a.ts", "", "a.ts"],
        ["src/", "src", ""],
        ["", "", ""],
    ])("%j is in folder %j, named %j", (path, dir, name) => {
        expect([dirOf(path), fileName(path)]).toEqual([dir, name]);
    });

    it.each([
        ["src/App.TSX", "tsx"],
        ["types/a.d.ts", "ts"],
        ["Makefile", ""],
        [".gitignore", "gitignore"],
        ["a.", ""],
        ["v1.2/Makefile", ""],
    ])("%j has the extension %j, from its name alone", (path, ext) => {
        expect(extensionOf(path)).toBe(ext);
    });

    it("joins a folder and a path as written, at the root the path alone", () => {
        expect([inDir("src/lib", "a.ts"), inDir("", "a.ts"), inDir("src", "../a.ts")]).toEqual(["src/lib/a.ts", "a.ts", "src/../a.ts"]);
    });

    it.each([
        ["src/./lib//a.ts", "src/lib/a.ts"],
        ["src/lib/../a.ts", "src/a.ts"],
        ["src/..", ""],
        ["src/lib/", "src/lib"],
        ["", ""],
        ["..", null],
        ["src/../../a.ts", null],
    ])("normalizes %j to %j, null above the root", (path, normal) => {
        expect(normalize(path)).toBe(normal);
    });

    it("lists a folder and each one above it, the root last", () => {
        expect([foldersUp("src/lib/langs"), foldersUp("src"), foldersUp("")]).toEqual([["src/lib/langs", "src/lib", "src", ""], ["src", ""], [""]]);
    });
});
