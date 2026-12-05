export type Root = {
    /** The folder the package folders start in. */
    dir: string;
    module: string;
    /** The source set, as Gradle names it: `commonMain`, `jvmTest`, `main`. */
    set: string;
};

/** Gradle's layout is `<module>/src/<set>/kotlin/…`; the flat multiplatform one (ktor's) `<module>/<platform>/src/…`. */
const FLAT = /^(.*?)\/(common|jvm|jvmAndPosix|posix|nix|darwin|desktop|linux\w*|windows|mingw\w*|macos\w*|ios\w*|tvos\w*|watchos\w*|js|wasmJs|wasmWasi|web|jsAndWasmShared|nonJvm|nonDarwinPosix|android\w*|native\w*|apple\w*)\/(src|test)\//;

export const gradleRootOf = (path: string): Root | null => {
    const g = /^(?:(.*?)\/)?src\/([A-Za-z0-9]+)\/(kotlin|java)\//.exec(path);
    if (g) return { dir: g[0].slice(0, -1), module: g[1] ?? "", set: g[2] };
    const f = FLAT.exec(path);
    if (f) return { dir: f[0].slice(0, -1), module: f[1], set: `${f[2]}${f[3] === "src" ? "Main" : "Test"}` };
    return null;
};

const isTest = (set: string) => /Test$|^test$/.test(set);
const groupOf = (set: string) => (set === "main" || set === "test" ? "" : set.replace(/(Main|Test)$/, ""));

/** The leaf platforms Kotlin's targets name their sets by; a set named so holds one platform's code. */
const LEAF = /^(jvm|android\w*|js|wasmJs|wasmWasi|(ios|macos|tvos|watchos|linux|mingw|androidNative)(X64|X86|Arm64|Arm32|SimulatorArm64|Arm32Hfp|Mips32|Mipsel32)?)$/;

/** Whether a set holds one platform's code (`jvmMain`), naming the platform; "" for a set of a module with one platform (`main`). */
const leafOf = (set: string): string | null => {
    const g = groupOf(set);
    if (g === "") return "";
    return LEAF.test(g) ? g.replace(/^android\w*$/, "android") : null;
};

/**
 * Whether code in one file surely can't see another's declarations, by their source sets. Which sets see which is the
 * build's, which the board doesn't read, so only what surely isn't seen counts: dropping a candidate the build sees
 * could pick a less specific overload.
 */
export const unseen = (from: string, to: string): boolean => {
    if (from === to) return false;
    const a = gradleRootOf(from);
    const b = gradleRootOf(to);
    if (!a || !b || a.dir === b.dir) return false;
    if (isTest(b.set) && !isTest(a.set)) return true;
    const la = leafOf(a.set);
    const lb = leafOf(b.set);
    // A platform's set and another's (jvmMain and jsMain, jvmTest and jsMain).
    if (la && lb && la !== lb) return true;
    if (a.module !== b.module) return isTest(b.set);
    // Common code never sees its module's other sets; a group's never sees a platform's.
    return (groupOf(a.set) === "common" && groupOf(b.set) !== "common") || (la === null && !!lb);
};

export const commonSet = (set: string): boolean => groupOf(set) === "common";
