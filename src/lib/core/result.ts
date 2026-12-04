export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };
export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const err = <E>(error: E): Result<never, E> => ({ ok: false, error });

export const DONE: Result<void, never> = ok(undefined);

// `run` starts at once, as a direct call would.
export const resultOf = <T>(run: () => Promise<T>): Promise<Result<T, unknown>> =>
    new Promise<T>((resolve) => resolve(run())).then(
        (value): Result<T, unknown> => ok(value),
        (thrown: unknown): Result<T, unknown> => err(thrown)
    );

export const eachInTurn = async <T, E>(items: Iterable<T>, step: (item: T) => Promise<Result<void, E>>): Promise<Result<void, E>> => {
    for (const item of items) {
        const done = await step(item);
        if (!done.ok) return done;
    }
    return DONE;
};
