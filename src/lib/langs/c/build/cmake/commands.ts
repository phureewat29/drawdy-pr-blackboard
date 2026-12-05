import { chunk, isNotNil } from "../../../../../vendor/es-toolkit.ts";
import { lookup } from "../../../../core/maps.ts";
import { defineOf, flagsIn, joinOptions } from "../flags.ts";
import { givenTo, type Part, type Reading } from "../file-build.ts";
import { patternOf } from "../sources.ts";
import { CMAKE_WORDS, passesOn, plain, scoped, type Command } from "./syntax.ts";
import type { Targets } from "./targets.ts";
import { listItems, type Expander } from "./variables.ts";

type CommandReader = (args: string[], name: string, branch: boolean) => Part[];

const DEFINITIONS_PROPERTY = /^(?:INTERFACE_)?COMPILE_DEFINITIONS(?:_\w+)?$/;
const OPTIONS_PROPERTY = /^(?:INTERFACE_)?COMPILE_(?:OPTIONS|FLAGS)$/;
const PASSED_PROPERTY = /^INTERFACE_(?:COMPILE_DEFINITIONS|COMPILE_OPTIONS|INCLUDE_DIRECTORIES)$/;
/** Where `file()`'s output is, by its mode, among the arguments after it. */
const FILE_OUTPUT = lookup<(rest: readonly string[]) => string | undefined>({
    WRITE: (rest) => rest[0],
    APPEND: (rest) => rest[0],
    GENERATE: (rest) => rest[rest.indexOf("OUTPUT") + 1],
    CONFIGURE: (rest) => rest[rest.indexOf("OUTPUT") + 1],
    COPY_FILE: (rest) => rest[1],
});

type Outputs = (args: readonly string[]) => string[];

/** Each argument belongs to the keyword before it (`OUTPUT gen.c DEPENDS gen.py`). */
const customOutputs: Outputs = (args) => {
    const keywords = args.flatMap((a, i) => (/^[A-Z][A-Z_]+$/.test(a) ? [i] : []));
    return keywords.flatMap((at, k) => (/^(?:OUTPUT|BYPRODUCTS)$/.test(args[at]) ? args.slice(at + 1, keywords[k + 1]) : []));
};

const OUTPUTS = lookup<Outputs>({
    add_custom_command: customOutputs,
    add_custom_target: customOutputs,
    configure_file: ([, out]) => (out ? [out] : []),
    file: ([mode, ...rest]) => {
        const out = FILE_OUTPUT(mode)?.(rest);
        return out ? [out] : [];
    },
});

/** What the build writes: a custom command's outputs and by-products, `configure_file()`'s and `file()`'s. */
export const outputsOf = ({ name, args }: Command): string[] => OUTPUTS(name)?.(args) ?? [];

/** The targets a property is set on (`set_property(TARGET a b …)`, `set_target_properties(a b PROPERTIES …)`). */
const propertyTargets = (name: string, args: readonly string[], at: number): string[] | null => {
    if (name === "set_target_properties") return args.slice(0, at);
    return name === "set_property" && args[0] === "TARGET" ? args.slice(1, at).filter((a) => !/^(?:APPEND|APPEND_STRING)$/.test(a)) : null;
};

export const createCommands = ({ path, dir, place, keep }: Reading, x: Expander, targets: Targets): ReadonlyMap<string, CommandReader> => {
    const define = (raw: string): Part => {
        const all = x.argumentValues(raw);
        const read = (all ?? []).map((v) => /^(?:-D|\/D)?\s*([A-Za-z_]\w*)(\(([^)]*)\))?(?:=([\s\S]*))?$/.exec(v.trim()));
        return { defines: read.filter(isNotNil).map((d) => defineOf(d[1], d[2] !== undefined ? d[3] : null, d[4], path)), openDefines: all === null || read.includes(null) };
    };
    /** Compile options; one in a variable the board doesn't follow is the command line's, as CMake's own are. */
    const flags = (raw: readonly string[]): Part[] => joinOptions(raw.flatMap((a) => x.argumentValues(a) ?? [a.replace(/\$\{[^}]*\}/g, " ")])).map((v) => flagsIn(v, path));
    /** C files compiled as C++: each named, or every one where a variable it can't follow names them. */
    const asCxx = (files: readonly string[]): Part => {
        const expanded = files.map((f) => x.expand(f));
        const named = expanded.filter(isNotNil);
        if (named.length < expanded.length) return { cxx: "all" };
        return { cxx: named.flatMap((e) => e.flatMap(listItems)).filter(Boolean).map((name) => ({ name, from: dir, conditional: false })) };
    };

    const include = (args: string[]): Part[] => {
        if (!args[0]) return [];
        const p = x.oneValue(args[0]);
        if (p === null) return [{ openDefines: true }];
        if (!p.includes("/") && !/\.cmake$/i.test(p)) return [{ modules: [p] }];
        const at = place(p);
        return at !== null && !p.startsWith("/") ? [{ includes: [at] }] : [];
    };
    const modulePath = (args: string[]): Part[] => {
        const dirs = args.slice(args.indexOf("CMAKE_MODULE_PATH") + 1).flatMap((a) => x.expand(a) ?? []);
        return [{ moduleDirs: dirs.flatMap((m) => (m && !m.startsWith("/") ? [place(m)] : [])).filter(isNotNil) }];
    };
    const cFlags = (args: string[]): Part[] => (args.some((a) => /^CMAKE_C_FLAGS\w*$/.test(a)) ? flags(args.filter((a) => !/^(?:APPEND|PREPEND|CMAKE_C_FLAGS\w*)$/.test(a))) : []);
    const modulePathOrFlags = (args: string[]) => (args.includes("CMAKE_MODULE_PATH") ? modulePath(args) : cFlags(args));
    const subdirectory = (args: string[]): Part[] => {
        if (!args[0]) return [];
        const p = x.located(args[0]);
        if (!/\$\{|\$</.test(p)) return [{ subdirs: [place(p)] }];
        // A folder a variable picks (`backends/${TLS}`): each file under any folder it may name is a variant.
        return [{ sources: [{ name: `${p}/**`, from: dir, conditional: true, match: patternOf(`${p}/**`, dir) }], subdirs: [null] }];
    };
    const includeDirs = (args: string[], name: string): Part[] => {
        const system = args.includes("SYSTEM");
        const ofTarget = name === "target_include_directories";
        const t = ofTarget ? x.oneValue(args[0] ?? "") : null;
        return (ofTarget ? scoped(args) : plain(args)).flatMap((part) =>
            part.items.flatMap((a) => {
                // A folder for those who install the library is none of its build's.
                if (CMAKE_WORDS.has(a) || (name.startsWith("set_") && !/[/.$]/.test(a)) || a.startsWith("$<INSTALL_INTERFACE:")) return [];
                const d = a.replace(/^\$<BUILD_INTERFACE:([^>]*)>$/, "$1");
                const folder = x.oneValue(d) ?? d;
                return [keep(folder, system), ...(t !== null && part.scope !== "plain" && passesOn(part.scope) ? [givenTo(t, [keep(folder, system)])] : [])];
            })
        );
    };
    /** `target_compile_definitions()` and its kin: each part for the folder, and what passes on for those that link the target. */
    const targetCompile =
        (apply: (items: string[]) => Part[]) =>
        (args: string[]): Part[] => {
            const t = x.oneValue(args[0] ?? "");
            return scoped(args).flatMap((part) => {
                const items = part.items.filter((a) => !CMAKE_WORDS.has(a) && a !== "REUSE_FROM");
                const passed = passesOn(part.scope);
                return [{ unnamed: t === null && passed }, ...apply(items), ...(t !== null && passed ? [givenTo(t, apply(items))] : [])];
            });
        };
    /** What a property gives one target (`passed`: an INTERFACE_ one it passes on) or the folder. */
    const property = (key: string, vals: readonly string[], passed: boolean, files: readonly string[] | null): Part[] => {
        if (DEFINITIONS_PROPERTY.test(key)) return vals.map((v) => define(v));
        if (OPTIONS_PROPERTY.test(key)) return flags(vals);
        if (key === "INTERFACE_INCLUDE_DIRECTORIES") return passed ? vals.flatMap(listItems).map((v) => keep(x.oneValue(v) ?? v)) : [];
        return key === "LANGUAGE" && files && vals.some((v) => /^CXX$/i.test(v)) ? [asCxx(files)] : [];
    };
    /** `PROPERTY name values…`, or `PROPERTIES name value …` in pairs; an INTERFACE_ one on targets is what each passes on, not the folder's own. */
    const properties = (args: string[], name: string): Part[] => {
        const multi = args.indexOf("PROPERTIES");
        const at = multi >= 0 ? multi : args.indexOf("PROPERTY");
        if (at < 0) return [];
        const props = args.slice(at + 1);
        const onTargets = propertyTargets(name, args, at);
        const files = name === "set_source_files_properties" || args[0] === "SOURCE" ? args.slice(name === "set_property" ? 1 : 0, at).filter((a) => !CMAKE_WORDS.has(a)) : null;
        const pairs = multi >= 0 ? chunk(props, 2) : [props];
        return pairs
            .filter((p) => p.length > 0)
            .flatMap(([key, ...vals]) => {
                const passed = onTargets && PASSED_PROPERTY.test(key) ? onTargets.map((t) => x.oneValue(t)) : null;
                if (passed === null) return property(key, vals, false, files);
                return [{ unnamed: passed.includes(null) }, ...passed.filter(isNotNil).map((t) => givenTo(t, property(key, vals, true, files)))];
            });
    };
    const propertiesAndFolders = (args: string[], name: string) => [...(args.includes("INCLUDE_DIRECTORIES") ? includeDirs(args, name) : []), ...properties(args, name)];

    return new Map<string, CommandReader>([
        ["include", include],
        ["set", modulePathOrFlags],
        ["list", modulePathOrFlags],
        ["string", cFlags],
        ["add_subdirectory", subdirectory],
        ["add_library", targets.add],
        ["add_executable", targets.add],
        ["target_sources", targets.sources],
        ["target_link_libraries", targets.links],
        ["link_libraries", targets.links],
        ["target_include_directories", includeDirs],
        ["include_directories", includeDirs],
        ["set_property", propertiesAndFolders],
        ["set_directory_properties", propertiesAndFolders],
        ["set_target_properties", propertiesAndFolders],
        ["set_source_files_properties", properties],
        ["add_compile_definitions", (args) => args.map((a) => define(a))],
        ["target_compile_definitions", targetCompile((items) => items.map((a) => define(a)))],
        ["target_compile_options", targetCompile(flags)],
        ["target_precompile_headers", targetCompile((items) => [{ forced: items }])],
        ["add_definitions", (args) => joinOptions(args).flatMap((a) => (/^(?:[-/]D|\$)/.test(a) ? [define(a)] : flags([a])))],
        ["add_compile_options", (args) => flags(args.filter((a) => !CMAKE_WORDS.has(a)))],
    ]);
};
