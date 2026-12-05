import { C_LIKE_LINES } from "../../engine/c-like.ts";
import type { CaseRule, LanguagePack } from "../../engine/pack.ts";

const TEST_FUN = /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|internal|private|protected|override|open|suspend)\s+)*fun\s+(`[^`]+`|\w+)\s*\(/;

const kotlinCase: CaseRule = (line, next) => {
    if (!/^\s*@(?:Test|ParameterizedTest|RepeatedTest|TestFactory)\b/.test(line)) return undefined;
    const m = TEST_FUN.exec(line) ?? TEST_FUN.exec(next ?? "");
    return m ? { name: m[1].replace(/`/g, ""), group: false } : undefined;
};

export const KOTLIN: LanguagePack = {
    id: "kt",
    name: "Kotlin",
    extensions: ["kt", "kts"],
    fences: ["kotlin"],
    // Scripts (`.kts`, mostly Gradle builds) keep the line patterns, so a Java PR touching one downloads no Kotlin parser.
    grammars: [{ name: "kotlin", extensions: ["kt"], package: "@tree-sitter-grammars/tree-sitter-kotlin", version: "1.1.0", file: "tree-sitter-kotlin.wasm", sha256: "7009d69453bc8735e438b2818a633efb21c88f99782769abba60dffedfab73f7", typedMethods: true }],
    highlight: { keywords: "fun val var class object interface if else when for while do return break continue try catch finally throw import package as is in out null true false this super override open data sealed suspend companion private public internal protected", comment: "//", blocks: true },
    lines: C_LIKE_LINES,
    tests: [/Tests?\.kt$/, /(^|\/)src\/\w+Test\/.+\.kt$/],
    cases: kotlinCase,
    naming: { member: "." },
};
