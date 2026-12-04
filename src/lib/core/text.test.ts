import { describe, expect, it } from "@jest/globals";
import { bracketsBalance, closingParen, lineAt, lineStartsOf, skipWhile, stripComments, wordSet } from "./text.ts";

describe("wordSet", () => {
    it("holds each word once", () => {
        expect([...wordSet("map filter map reduce")]).toEqual(["map", "filter", "reduce"]);
    });

    it("splits at single spaces only", () => {
        expect(wordSet("a  b").has("")).toBe(true);
    });
});

describe("stripComments", () => {
    it.each([
        ["package main // the entry\n", "package main \n"],
        ["/* a\n * b */package x", "package x"],
        ["a /* one */ b /* two */ c", "a  b  c"],
        ["// see /*\npackage x\n// */", "\npackage x\n"],
        ['s := "http://x"', 's := "http:'],
    ])("strips %j", (text, stripped) => {
        expect(stripComments(text)).toBe(stripped);
    });
});

describe("closingParen", () => {
    it.each([
        ["$(f a,$(g b)) c", 0, 12],
        ["(a)(b)", 3, 5],
        ["f(a", 0, -1],
        ["no call", 0, -1],
    ])("finds where the ( of %j from %i closes", (text, from, end) => {
        expect(closingParen(text, from)).toBe(end);
    });

    it("reads tokens as it reads characters", () => {
        expect(closingParen(["f", "(", "(", "x", ")", ",", "y", ")", "+", "1"], 1)).toBe(7);
    });

    it("counts brackets of other kinds as text", () => {
        expect(closingParen("([)]", 0)).toBe(2);
    });
});

describe("bracketsBalance", () => {
    it.each([
        [["{", "(", "x", ")", "[", "]", "}"], true],
        [["(", "x"], false],
        [[")"], false],
        [["]", "[", "]"], false],
        [["(", "]"], false],
        [["(", "[", ")", "]"], false],
        [["constructor", "toString"], true],
        [[], true],
    ])("%j pairs up: %s", (tokens, balanced) => {
        expect(bracketsBalance(tokens)).toBe(balanced);
    });
});

describe("lines", () => {
    it.each([
        ["", [0]],
        ["one", [0]],
        ["a\nb\n", [0, 2, 4]],
        ["a\r\n\nb", [0, 3, 4]],
        ["\n\nx", [0, 1, 2]],
    ])("starts the lines of %j", (text, starts) => {
        expect(lineStartsOf(text)).toEqual(starts);
    });

    it("finds an offset's line: a newline ends its own line, and past the end is the last", () => {
        const starts = lineStartsOf("a\nb\n");
        expect([0, 1, 2, 3, 4, 99].map((offset) => lineAt(starts, offset))).toEqual([1, 1, 2, 2, 3, 3]);
    });
});

describe("skipWhile", () => {
    const space = (c: string) => c === " ";

    it.each([
        ["a  b", 1, 3],
        ["a  b", 0, 0],
        ["a   ", 1, 4],
        ["", 0, 0],
        ["ab", 5, 5],
    ])("skips the spaces of %j from %i to %i", (text, from, to) => {
        expect(skipWhile(text, from, space)).toBe(to);
    });
});
