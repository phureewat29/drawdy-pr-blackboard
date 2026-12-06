import type { Result } from "../lib/core/result.ts";
import { invariant } from "../vendor/es-toolkit.ts";

/** `value`, for a test that expects it there: fails naming `what` otherwise. */
export const present = <T>(value: T, what = "a value"): NonNullable<T> => {
    invariant(value !== null && value !== undefined, `expected ${what}, got none`);
    return value;
};

/** What a result holds, for a test that expects it to succeed: fails with its error otherwise. */
export const valueOf = async <T, E>(result: Result<T, E> | Promise<Result<T, E>>): Promise<T> => {
    const settled = await result;
    if (!settled.ok) throw new Error(`expected a value, got ${JSON.stringify(settled.error)}`);
    return settled.value;
};

/** Why a result failed, for a test that expects it to: fails with its value otherwise. */
export const errorOf = async <T, E>(result: Result<T, E> | Promise<Result<T, E>>): Promise<E> => {
    const settled = await result;
    if (settled.ok) throw new Error(`expected a failure, got ${JSON.stringify(settled.value)}`);
    return settled.error;
};
