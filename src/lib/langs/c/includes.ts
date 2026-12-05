/**
 * The board can't run the build, so it reads the include folders the build files write (`build.ts`) and guesses none
 * from the layout. A system header, or an angle include found nowhere in a conditional's branch (`#ifdef USE_LIBSSH2`),
 * is outside the repository: never read, and never where a repository's name comes from (`reserved.ts`).
 */

import { dirOf, inDir, normalize } from "../../core/paths.ts";
import { uniq } from "../../../vendor/es-toolkit.ts";

const SYSTEM = /^(?:sys|netinet|netinet6|arpa|net|linux|asm|asm-generic|bits|gnu|mach|machine|mach-o|libkern|os|dispatch|xlocale|secure|malloc|CoreFoundation|CoreServices|Security|SystemConfiguration|IOKit|CommonCrypto|openssl|windows|winrt|android|valgrind|sanitizer|systemd|kernel|readline|editline)\/|^(?:assert|complex|ctype|errno|fenv|float|inttypes|iso646|limits|locale|math|setjmp|signal|stdalign|stdarg|stdatomic|stdbit|stdbool|stdckdint|stddef|stdint|stdio|stdlib|stdnoreturn|string|strings|tgmath|threads|time|uchar|wchar|wctype|unistd|fcntl|pthread|pthread_np|dirent|dlfcn|poll|sched|semaphore|syslog|termios|termio|utime|utmp|glob|fnmatch|grp|pwd|netdb|ifaddrs|regex|spawn|libgen|langinfo|iconv|nl_types|search|ucontext|execinfo|malloc|malloc_np|alloca|memory|io|direct|process|share|conio|windows|winsock|winsock2|ws2tcpip|ws2ipdef|wincrypt|winbase|windef|winnt|winerror|winreg|winioctl|winapifamily|wtypes|processenv|iphlpapi|mstcpip|mswsock|bcrypt|ntsecapi|schannel|security|sspi|shlwapi|shlobj|shellapi|tlhelp32|psapi|dbghelp|objbase|versionhelpers|sdkddkver|_mingw|BaseTsd|tchar|intrin|intrinsics|x86intrin|immintrin|mmintrin|xmmintrin|emmintrin|pmmintrin|tmmintrin|smmintrin|nmmintrin|wmmintrin|ammintrin|lsxintrin|lasxintrin|s390intrin|altivec|arm_neon|arm_sve|arm_acle|arm_fp16|riscv_vector|cpuid|cet|endian|byteswap|features|err|getopt|paths|resolv|libintl|link|elf|ftw|mntent|shadow|crypt|unwind|libunwind|libproc|Availability|AvailabilityMacros|TargetConditionals|ConditionalMacros)\.h$/;

/** `open`: a build file writes an include folder the board can't place. */
export type Search = { dirs: readonly string[]; open: boolean };
export const NO_SEARCH: Search = { dirs: [], open: false };

export const candidatesOf = (from: string, spec: string, angle: boolean, search: Search = NO_SEARCH): { own: string | null; others: string[] } | "system" => {
    if (!spec || /^\/|^[A-Za-z]:/.test(spec)) return "system";
    const own = angle ? null : normalize(inDir(dirOf(from), spec));
    // A system header is looked for in the includer's folder alone, where a quoted one would be found first.
    if (SYSTEM.test(spec)) return own ? { own, others: [] } : "system";
    if (search.open) return { own, others: [] };
    const others = search.dirs.map((d) => normalize(inDir(d, spec))).filter((c): c is string => !!c && c !== own);
    return { own, others: uniq(others) };
};

/** An include outside the repository is `lenient` where only its place in a conditional's branch says so; `pending` names the paths the reads haven't asked about. */
export type Resolved = { kind: "file"; path: string } | { kind: "system"; lenient?: true } | { kind: "pending"; paths: string[] } | { kind: "unknown" };

/** Every compiler looks in the includer's folder first. */
const ownFile = (own: string, exists: (path: string) => boolean | undefined): Resolved | null => {
    const known = exists(own);
    if (known === undefined) return { kind: "pending", paths: [own] };
    return known ? { kind: "file", path: own } : null;
};

/** `exists` gives undefined for a path the reads never asked about. */
export const resolveInclude = (from: string, spec: string, angle: boolean, exists: (path: string) => boolean | undefined, search: Search = NO_SEARCH, conditional = false): Resolved => {
    const c = candidatesOf(from, spec, angle, search);
    if (c === "system") return { kind: "system" };
    const first = c.own ? ownFile(c.own, exists) : null;
    if (first) return first;
    if (SYSTEM.test(spec)) return { kind: "system" };
    if (search.open) return { kind: "unknown" };
    const pending = c.others.filter((p) => exists(p) === undefined);
    if (pending.length > 0) return { kind: "pending", paths: pending };
    const found = c.others.filter((p) => exists(p) === true);
    if (found.length === 1) return { kind: "file", path: found[0] };
    if (found.length > 1) return { kind: "unknown" };
    // Found nowhere, in a branch only some builds compile, where build files give the folders: a platform's or an optional library's header.
    return angle && conditional && search.dirs.length > 0 ? { kind: "system", lenient: true } : { kind: "unknown" };
};
