import { limitAsync, noop } from "../../vendor/es-toolkit.ts";

// One that rejects is dropped, so the key's next call starts again.
export const startOncePerKey = <K, A extends unknown[], T>(start: (key: K, ...args: A) => Promise<T>): ((key: K, ...args: A) => Promise<T>) => {
    const started = new Map<K, Promise<T>>();
    return (key, ...args) => {
        const known = started.get(key);
        if (known) return known;
        // Passed on, not swallowed: a caller that drops the rejection is still reported.
        const made = start(key, ...args).catch((err: unknown) => {
            started.delete(key);
            throw err;
        });
        started.set(key, made);
        return made;
    };
};

export const startOnce = <A extends unknown[], T>(start: (...args: A) => Promise<T>): ((...args: A) => Promise<T>) => {
    const once = startOncePerKey((_: null, ...args: A) => start(...args));
    return (...args) => once(null, ...args);
};

// `Promise.withResolvers`, which the ES2023 lib this builds against lacks.
export type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };

export const deferred = <T>(): Deferred<T> => {
    // A holder, as `new Promise` hands `resolve` only to its executor, which runs before it returns.
    const held: Pick<Deferred<T>, "resolve"> = { resolve: noop };
    const promise = new Promise<T>((resolve) => {
        held.resolve = resolve;
    });
    return { promise, resolve: held.resolve };
};

// A failing job doesn't stop the ones queued after it.
export const serial = () => limitAsync(<T>(job: () => Promise<T>): Promise<T> => job(), 1);
