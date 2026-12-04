import { invariant } from "../../vendor/es-toolkit.ts";

type Store<K, V> = { get: (key: K) => V | undefined; set: (key: K, value: V) => unknown };

// No value may be undefined: that marks one not made yet.
export const getOrMake = <K, V extends NonNullable<unknown> | null>(map: Store<K, V>, key: K, make: () => V): V => {
    const known = map.get(key);
    if (known !== undefined) return known;
    const value = make();
    map.set(key, value);
    return value;
};

export const pushTo = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
    getOrMake(map, key, () => []).push(value);
};

// Keys in the order first met: es-toolkit's `groupBy` builds a record, whose `Object.entries` puts integer-like keys first.
export const groupToMap = <T, K>(items: Iterable<T>, keyOf: (item: T) => K): Map<K, T[]> =>
    Array.from(items).reduce((groups, item) => {
        pushTo(groups, keyOf(item), item);
        return groups;
    }, new Map<K, T[]>());

/**
 * A table for open string keys with one value type, read by key: it answers only the table's own keys. Indexed, a key
 * such as `constructor`, `toString` or `__proto__` gives what every object inherits, and node types and HTML tag names
 * can be such words.
 */
export const lookup = <V>(table: Readonly<Record<string, V>>): ((key: string) => V | undefined) => {
    const entries = new Map(Object.entries(table));
    return (key) => entries.get(key);
};

// `lookup` for a table whose entries each have a type of their own (a handler per event).
export const own = <R extends object, K extends keyof R>(table: R, key: K): R[K] | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);

export const getOrThrow = <K, V>(map: ReadonlyMap<K, V>, key: K): V => {
    const value = map.get(key);
    invariant(value !== undefined, `no entry for ${String(key)}`);
    return value;
};
