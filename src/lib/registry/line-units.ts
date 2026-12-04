/**
 * For a file no parser reads. A declaration runs until the code returns to its indentation, which holds for formatted
 * code. These cards draw no strings: a name alone says nothing about which declaration it means.
 */

import type { LinePattern, Lines, UnitKind } from "../engine/pack.ts";
import { packById, type Language } from "./language.ts";
import { expandTabs } from "../core/text.ts";
import { firstResult } from "../core/lists.ts";

type LineUnit = {
    name: string;
    kind: UnitKind;
    /** First and last head line, 1-based, inclusive. */
    start: number;
    end: number;
    indent: number;
    parent?: string;
};

const indentOf = (line: string): number => expandTabs(line.slice(0, line.search(/[^ \t]|$/))).length;

export const isBlank = (line: string) => line.trim() === "";
// In the language's own syntax: `#` is a comment in Python but a private name in TypeScript.
export const isComment = (line: string, lang: Language) => /^\s*(\/\/|\/\*|\*(\s|\/|$))/.test(line) || packById(lang)?.lines?.comments?.test(line) === true;
export const isDecorator = (line: string) => /^\s*@/.test(line);
const isCloser = (line: string) => /^\s*(\}|\)|\]|>|end\b)/.test(line);
// As in `): Response {`.
const opensAgain = (line: string) => /(\{|\(|\[|=>|:)\s*$/.test(line.trim());

const KEYWORDS = new Set([
    "if", "for", "while", "switch", "catch", "return", "function", "else", "do", "try", "await", "new", "throw",
    "typeof", "delete", "void", "yield", "super", "import", "export", "case", "with", "elif", "when",
]);

const extentEnd = (lines: readonly string[], start: number, inside: RegExp | undefined): number => {
    const indent = indentOf(lines[start - 1]);
    let last = start;
    // hot path: a scan down from a declaration's line to where it ends; as a findIndex from the file's start, lineUnits took 78% longer (Rust 156%; 235 files, 563k lines).
    for (let i = start + 1; i <= lines.length; i++) {
        const line = lines[i - 1];
        if (isBlank(line)) continue;
        if (indentOf(line) > indent || inside?.test(line)) {
            last = i;
            continue;
        }
        if (!isCloser(line)) break;
        last = i;
        if (!opensAgain(line)) break;
    }
    return last;
};

// A field's type, closing at its own indentation, that goes on to a body: `) => R = (a) => {`.
const opensBody = (lines: readonly string[], start: number, end: number, indent: number): boolean => {
    const closer = lines.slice(start, end).find((line) => !isBlank(line) && indentOf(line) === indent && isCloser(line));
    return closer !== undefined && /(=>\s*\{|=\s*\()\s*$/.test(closer.trim());
};

const firstMemberIndent = (lines: readonly string[], container: LineUnit, lang: Language): number => {
    const member = lines.slice(container.start, container.end).find((line) => !isBlank(line) && !isComment(line, lang) && !isCloser(line));
    return member !== undefined ? indentOf(member) : container.indent + 2;
};

type Found = { unit: LineUnit; holds: boolean };

const unitAt = (lines: readonly string[], i: number, container: LineUnit | undefined, lang: Language, rules: Lines): Found | null => {
    const line = lines[i - 1];
    const indent = indentOf(line);
    const takenBy = (p: LinePattern): Found | null => {
        if ((p.topOnly && indent > 0) || (p.inClassOnly && !container)) return null;
        const m = p.re.exec(line);
        const name = m?.[p.group ?? 1];
        // A statement in a class can look like a method, so a keyword is no name, unless every pattern starts with a keyword: `def delete`, `fn new`.
        if (!m || !name || (!rules.keywordLed && KEYWORDS.has(name.replace(/^#/, "")))) return null;
        // A method is a direct member of its class, not a statement.
        if (p.inClassOnly && container && (indent !== firstMemberIndent(lines, container, lang) || /;\s*$/.test(line))) return null;
        const end = extentEnd(lines, i, rules.inside);
        if (p.arrowField && !opensBody(lines, i, end, indent)) return null;
        const kind = p.kind === "function" && container && indent > container.indent ? "method" : p.kind;
        const owner = p.owner ? m[p.owner] : container?.name;
        return { unit: { name, kind, start: i, end, indent, ...(owner ? { parent: owner } : {}) }, holds: p.container === true };
    };
    return firstResult(rules.patterns ?? [], takenBy) ?? null;
};

export const lineUnits = (lines: readonly string[], lang: Language): LineUnit[] => {
    const rules = packById(lang)?.lines;
    if (!rules?.patterns?.length) return [];
    const units: LineUnit[] = [];
    // Containers in the order found; one that has ended leaves once it is the last.
    const containers: LineUnit[] = [];
    let functionsEnd = 0;
    // hot path: one pass down a file's lines, the open containers and where the functions found end as its state; as a reduce over a record, lineUnits took 4.1 to 4.8% longer (235 files, 563k lines).
    for (let i = 1; i <= lines.length; i++) {
        const line = lines[i - 1];
        if (isBlank(line) || isComment(line, lang)) continue;
        // hot path: pops the containers that ended above this line, at most the few open.
        while (containers.length > 0 && containers[containers.length - 1].end < i) containers.pop();
        // Helpers nested in a function belong to it: a reader thinks of the change as one to the outer function.
        if (i <= functionsEnd) continue;
        const found = unitAt(lines, i, containers.at(-1), lang, rules);
        if (!found) continue;
        units.push(found.unit);
        if (found.holds) containers.push(found.unit);
        if (found.unit.kind === "function" || found.unit.kind === "method") functionsEnd = Math.max(functionsEnd, found.unit.end);
    }
    return units;
};
