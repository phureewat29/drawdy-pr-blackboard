import { macroOf, type Macro } from "../preproc.ts";
import type { Part } from "./file-build.ts";

/** A definition a build file writes: `1` without a value, as the compiler takes it. */
export const defineOf = (name: string, params: string | null, value: string | undefined, file: string): Macro =>
    macroOf(name, params, value === undefined ? "1" : value.replace(/^'([\s\S]*)'$/, "$1").replace(/\\(.)/g, "$1"), 0, file);

/** Where a flag may start: the text's start, or after a space, a quote, a bracket, a comma, `=` or `;`. */
const AT = String.raw`(?:^|(?<=[\s'"(,=[;]))`;
/** A definition (`-DNAME`, `-D NAME=value`, `-D'f(x)=…'`, MSVC's `/DNAME`) or an undefinition (`-UNAME`). */
const DEFINE_FLAG = new RegExp(String.raw`${AT}([-/])([DU])[ \t]*['"]?([A-Za-z_]\w*)(\(([^)]*)\))?(?:=((?:"[^"]*"|'[^']*'|\\.|[^\s'"])*))?(?=[\s'",)\]]|$)`, "g");
/** A definition whose name the text doesn't hold: `-D$(NAME)`, `-D@DEFS@`, `-D${NAME}`, or a string added to after `-D` (Meson's `'-D' + name`). */
const OPEN_DEFINE = new RegExp(String.raw`${AT}-D[ \t]*(?:['"]?[$@]|['"]\s*\+)`);
const FORCED = new RegExp(String.raw`${AT}(?:-include|-imacros|/FI)[ \t]*['"]?([^\s'",)]+)`, "g");
const AS_CXX = new RegExp(String.raw`${AT}(?:-x[ \t]*c\+\+|--language=c\+\+|[-/]TP)(?=[\s'",)]|$)`);

/** Options whose value is the next argument where written apart (`-include mock.h`, `-D NAME`, `-x c++`). */
const TAKES_NEXT = /^(?:-include|-imacros|-D|-U|-x|\/D|\/U|\/FI|-isystem|-iquote|-I)$/;

export const flagsIn = (text: string, file: string): Part => ({
    defines: [...text.matchAll(DEFINE_FLAG)].map((m) => {
        const undefines = m[2] === "U";
        return defineOf(m[3], undefines || m[4] === undefined ? null : m[5], undefines ? undefined : m[6], file);
    }),
    openDefines: OPEN_DEFINE.test(text),
    forced: [...text.matchAll(FORCED)].map((m) => m[1]),
    cxx: AS_CXX.test(text) ? "all" : [],
});

/** Options as one string each: CMake's `SHELL:` prefix dropped, and an option written apart from its value joined to it (`-include`, `mock.h`). */
export const joinOptions = (args: readonly string[]): string[] =>
    args.reduce<string[]>((out, arg) => {
        const a = arg.replace(/^SHELL:/, "");
        const last = out.at(-1);
        // An option still bare takes this argument as its value; joined, it no longer matches TAKES_NEXT.
        if (last !== undefined && TAKES_NEXT.test(last)) out[out.length - 1] = `${last} ${a}`;
        else out.push(a);
        return out;
    }, []);
