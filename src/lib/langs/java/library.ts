// A supertype neither read nor listed in `jdk.ts` may hold any member.

import { once } from "../../../vendor/es-toolkit.ts";
import { getOrThrow } from "../../core/maps.ts";
import { wordSet } from "../../core/text.ts";
import { JDK_ALIASES, JDK_EXPORTS, JDK_PACKAGES, JDK_TYPES } from "./jdk.ts";
import type { Access } from "./nodes.ts";

export type Lib = {
    k: "lib";
    fqn: string;
    iface: boolean;
    supers: readonly string[];
    /** False for a type the table holds for its supertypes alone. */
    members: boolean;
    /** `params` as the table writes them, a varargs one as its array (`java.lang.String[]`), a type variable `?`. */
    methods: readonly { name: string; n: number; varargs: boolean; access: Access; isStatic: boolean; abstract: boolean; key: string | null; params: readonly string[] }[];
    fields: ReadonlySet<string>;
    types: ReadonlySet<string>;
};

const libOf = (line: string): Lib => {
    const [fqn, kind, supers, methods, fields, types] = line
        .replace(/!([0-9a-z]+)/g, (_, n: string) => JDK_ALIASES[parseInt(n, 36)])
        .replace(/@([0-9a-z]+)\./g, (_, n: string) => `${JDK_PACKAGES[parseInt(n, 36)]}.`)
        .split("|");
    return {
        k: "lib",
        fqn,
        iface: kind.toLowerCase() === "i",
        supers: supers ? supers.split(",") : [],
        members: kind === "i" || kind === "c",
        methods: (methods ? methods.split(" ") : []).map((m) => {
            const parts = m.split(":");
            const sig = parts[parts.length - 1];
            const flags = parts.slice(0, -1);
            const list = sig.slice(sig.indexOf("(") + 1, -1);
            const varargs = list.endsWith("...");
            const written = list ? list.replace(/\.\.\.$/, "").split(",") : [];
            const params = written.map((p, i) => (varargs && i === written.length - 1 && p !== "?" ? `${p}[]` : p));
            const key = params.includes("?") ? null : params.join(",");
            return { name: sig.slice(0, sig.indexOf("(")), n: params.length, varargs, access: flags.includes("p") ? "protected" : "public", isStatic: flags.includes("s"), abstract: flags.includes("a"), key, params };
        }),
        fields: new Set(fields ? fields.split(" ") : []),
        types: new Set(types ? types.split(" ") : []),
    };
};

const libs = once(
    (): ReadonlyMap<string, Lib> =>
        new Map(
            JDK_TYPES.split("\n").map((line) => {
                const l = libOf(line);
                return [l.fqn, l];
            })
        )
);

/** `java.util.Map.Entry`. */
export const libNamed = (fqn: string): Lib | undefined => libs().get(fqn);

/** One the table always holds: `java.lang.Object`, `java.lang.Enum`. */
export const jdkType = (fqn: string): Lib => getOrThrow(libs(), fqn);

export const OBJECT = (): Lib => jdkType("java.lang.Object");

/** What an interface with no superinterface declares: Object's public methods, abstract (JLS 9.2). */
export const INTERFACE_OBJECT = once((): Lib => ({ ...OBJECT(), iface: true, methods: OBJECT().methods.filter((m) => m.access === "public").map((m) => ({ ...m, abstract: true })) }));

const exportedPackages = once(
    (): ReadonlySet<string> =>
        new Set(
            JDK_EXPORTS.split("\n").flatMap((line) => {
                const [around, names] = line.split("|");
                return names.split(" ").map((n) => `${around}.${n}`);
            })
        )
);

/** A build takes such a package's types from the JDK whatever a source root holds (netty's stubs of `com.sun.nio.sctp`). */
export const jdkPackage = (pkg: string): boolean => /^java(\.|$)/.test(pkg) || exportedPackages().has(pkg);

/** java.lang's types since Java 8. */
export const JAVA_LANG: ReadonlySet<string> = wordSet(
    "AbstractMethodError Appendable ArithmeticException ArrayIndexOutOfBoundsException ArrayStoreException AssertionError AutoCloseable Boolean BootstrapMethodError Byte Character CharSequence Class ClassCastException ClassCircularityError ClassFormatError ClassLoader ClassNotFoundException ClassValue CloneNotSupportedException Cloneable Comparable Deprecated Double Enum EnumConstantNotPresentException Error Exception ExceptionInInitializerError Float FunctionalInterface IllegalAccessError IllegalAccessException IllegalArgumentException IllegalCallerException IllegalMonitorStateException IllegalStateException IllegalThreadStateException IncompatibleClassChangeError IndexOutOfBoundsException InheritableThreadLocal InstantiationError InstantiationException Integer InternalError InterruptedException Iterable LayerInstantiationException LinkageError Long Math NegativeArraySizeException NoClassDefFoundError NoSuchFieldError NoSuchFieldException NoSuchMethodError NoSuchMethodException NullPointerException Number NumberFormatException Object OutOfMemoryError Override Readable ReflectiveOperationException Runnable Runtime RuntimeException SafeVarargs SecurityException Short StackOverflowError StackTraceElement StackWalker StrictMath String StringBuffer StringBuilder StringIndexOutOfBoundsException SuppressWarnings System Thread ThreadDeath ThreadGroup ThreadLocal Throwable TypeNotPresentException UnknownError UnsatisfiedLinkError UnsupportedClassVersionError UnsupportedOperationException VerifyError VirtualMachineError Void"
);
