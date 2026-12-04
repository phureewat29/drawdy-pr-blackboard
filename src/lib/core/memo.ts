import { memoize } from "../../vendor/es-toolkit.ts";

/**
 * A key's entry, and while its value is made, that value's frame on the stack.
 * `making`: its depth there, -1 once made; `value`: `cycle` till then. `until`:
 * the frame it is kept until (Infinity: for good). `low`: the outermost frame
 * whose value it read while that value was being made. `drops`: what to forget
 * once it is made.
 */
type Entry<V> = { value: V; making: number; until: number; low: number; drops: (() => void)[] | null };

type ScopedCache<K, V> = { get: (key: K) => Entry<V> | undefined; set: (key: K, entry: Entry<V>) => unknown; delete: (key: K) => unknown };

const readFrom = (reader: Entry<unknown> | undefined, from: number): void => {
    if (reader && from < reader.low) reader.low = from;
};

/**
 * For caches that read one another across a cycle: they share one stack of the values being made. A key asked while
 * it is being made gives `cycle`. A value that read another key's while that key was being made is kept only until
 * that key is made; asked again, it is made again. So no value outlives the making of a key whose `cycle` it stands
 * on. Where a value is everything its key reaches, no answer depends on which key is asked first; otherwise the order
 * picks which key of a cycle meets its own `cycle`. Each ask of a dropped value makes the rest of its cycle again:
 * asking every key of a 1000-key cycle costs about 22 ms.
 */
export const cycleScope = () => {
    // Outermost first.
    const stack: Entry<unknown>[] = [];
    const scoped = <K, V>(cache: ScopedCache<K, V>, key: K, cycle: V, make: () => V): V => {
        const known = cache.get(key);
        const reader = stack[stack.length - 1];
        if (known) {
            readFrom(reader, known.making >= 0 ? known.making : known.until);
            return known.value;
        }
        const depth = stack.length;
        const entry: Entry<V> = { value: cycle, making: depth, until: Infinity, low: Infinity, drops: null };
        stack.push(entry);
        cache.set(key, entry);
        try {
            entry.value = make();
            entry.making = -1;
            if (entry.low < depth) {
                entry.until = entry.low;
                (stack[entry.low].drops ??= []).push(() => cache.delete(key));
                readFrom(reader, entry.low);
            }
            return entry.value;
        } finally {
            // A make that throws has a bug: it must not leave its frame on the stack or its key being made.
            if (entry.making >= 0) cache.delete(key);
            stack.pop();
            entry.drops?.forEach((drop) => drop());
            entry.drops = null;
        }
    };
    return {
        perObject: <O extends object, V>(cycle: V, make: (o: O) => V): ((o: O) => V) => {
            const cache = new WeakMap<O, Entry<V>>();
            return (o) => scoped(cache, o, cycle, () => make(o));
        },
        perKey: <O extends object, K, V>(cycle: V, make: (o: O, key: K) => V): ((o: O, key: K) => V) => {
            const byObject = memoize((_: O) => new Map<K, Entry<V>>(), { cache: new WeakMap() });
            return (o, key) => scoped(byObject(o), key, cycle, () => make(o, key));
        },
    };
};

// `perObject` and `perKey` each take a `cycleScope` of their own: for a cache no other cache reads across a cycle.
export const perObject = <O extends object, V>(cycle: V, make: (o: O) => V): ((o: O) => V) => cycleScope().perObject(cycle, make);

export const perKey = <O extends object, K, V>(cycle: V, make: (o: O, key: K) => V): ((o: O, key: K) => V) => cycleScope().perKey(cycle, make);

export type CycleScope = ReturnType<typeof cycleScope>;

// No `cycle`, so only for a read that never asks for its own value.
export const perTree = <O extends object, V>(make: (o: O) => V): ((o: O) => V) => memoize(make, { cache: new WeakMap() });
