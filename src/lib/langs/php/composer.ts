/**
 * Composer's PSR-4 lookup from the root `composer.json`: the longest prefix first, each of its folders in order, and
 * the first file that exists loads. A class no prefix maps (a package's, PHP's own) is no file of the repository's.
 */

import { attempt, isPlainObject, isString } from "../../../vendor/es-toolkit.ts";
import { groupToMap } from "../../core/maps.ts";

type Prefix = { prefix: string; dirs: string[] };

const fieldOf = (value: unknown, key: string): unknown => (isPlainObject(value) ? value[key] : undefined);

const entriesOf = (section: unknown): [string, unknown][] => {
    const map = fieldOf(section, "psr-4");
    return isPlainObject(map) ? Object.entries(map) : [];
};

/** A folder as the map writes it, `src/`, as a path prefix; "" for the root. */
const folder = (dir: string): string => `${dir}/`.replace(/^(\.?\/)+/, "").replace(/\/+$/, "/");

const foldersOf = (dirs: unknown): string[] => {
    const list: unknown[] = Array.isArray(dirs) ? dirs : [dirs];
    return list.filter(isString).filter((d) => !d.startsWith("/") && !d.includes("..")).map(folder);
};

export const prefixesOf = (text: string | undefined): Prefix[] => {
    if (text === undefined) return [];
    const [, json] = attempt((): unknown => JSON.parse(text));
    const entries = [fieldOf(json, "autoload"), fieldOf(json, "autoload-dev")].flatMap(entriesOf);
    return [...groupToMap(entries, ([prefix]) => prefix)].map(([prefix, list]) => ({ prefix, dirs: list.flatMap(([, dirs]) => foldersOf(dirs)) })).sort((a, b) => b.prefix.length - a.prefix.length);
};

/** `Foo\Bar\Baz` under `"Foo\\": "src/"` is `src/Bar/Baz.php`. Prefixes match case for case, as Composer's do. */
export const classFiles = (prefixes: readonly Prefix[], fqn: string): string[] =>
    prefixes.flatMap(({ prefix, dirs }) => {
        const rest = fqn.slice(prefix.length);
        const mapped = prefix === "" || (prefix.endsWith("\\") && fqn.startsWith(prefix));
        return mapped && /^\w+(\\\w+)*$/.test(rest) ? dirs.map((d) => `${d}${rest.replace(/\\/g, "/")}.php`) : [];
    });
