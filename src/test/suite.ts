/**
 * What a suite holds between its hooks and its tests, and the stand-ins its tests share. It imports Jest's hooks, so
 * no file a script imports (the parser, the fakes, the fixtures) may import it.
 */

import { beforeAll, beforeEach } from "@jest/globals";
import { deferred, type Deferred } from "../lib/core/promises.ts";
import { invariant } from "../vendor/es-toolkit.ts";

type Made<T> = { made: false } | { made: true; value: T };

const madeIn =
    (hook: typeof beforeAll, name: string) =>
    <T>(make: () => T | Promise<T>, timeout?: number): (() => T) => {
        const held: { now: Made<T> } = { now: { made: false } };
        hook(async () => {
            held.now = { made: true, value: await make() };
        }, timeout);
        return () => {
            const now = held.now;
            invariant(now.made, `read before the suite's ${name} made it`);
            return now.value;
        };
    };

/** A value the suite makes once, in a `beforeAll` this registers: read it in a test or a later hook. */
export const loaded = madeIn(beforeAll, "beforeAll");

/** A value made anew for each test, in a `beforeEach` this registers: read it in the test. */
export const fresh = madeIn(beforeEach, "beforeEach");

/** `fn`, keeping the arguments of each call, in order, in `calls`. */
export const calls = <A extends unknown[], R>(fn: (...args: A) => R): ((...args: A) => R) & { readonly calls: readonly A[] } => {
    const seen: A[] = [];
    return Object.assign(
        (...args: A) => {
            seen.push(args);
            return fn(...args);
        },
        { calls: seen }
    );
};

/** Element ids for a board a test builds: `prefix0`, `prefix1` and on. */
export const idsFrom = (prefix: string): (() => string) => {
    const next = { n: 0 };
    return () => `${prefix}${next.n++}`;
};

/**
 * A gate a test closes and opens: while it is closed, `pass()` waits for it to open; open, it lets through at once.
 * Opening lets every waiter through together.
 */
export const gate = () => {
    const state: { closed: Deferred<void> | null } = { closed: null };
    return {
        close: () => {
            state.closed ??= deferred<void>();
        },
        open: () => {
            state.closed?.resolve();
            state.closed = null;
        },
        pass: async () => {
            await state.closed?.promise;
        },
    };
};
