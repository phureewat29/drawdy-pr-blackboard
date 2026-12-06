/**
 * The one task of a kind under way, an open or a pick-up, by its token: beginning one stops the one before, and
 * cancelling stops it. A stopped one finds out between steps (`alive`), so nothing it does after counts.
 */

import { noop } from "../../vendor/es-toolkit.ts";

type Slot<T> = {
    /** Makes `job` the one under way, stopping the one before. Resolves when it is stopped in turn. */
    begin: (job: T) => Promise<void>;
    alive: (job: T) => boolean;
    busy: () => boolean;
    /** `job` ended on its own: the slot is free, unless another took it. */
    end: (job: T) => void;
    cancel: () => void;
};

type SlotState<T> = { live: T | null; stop: () => void };

export const createSlot = <T>(): Slot<T> => {
    const state: SlotState<T> = { live: null, stop: noop };
    return {
        begin: (job) => {
            state.stop();
            state.live = job;
            return new Promise((resolve) => (state.stop = resolve));
        },
        alive: (job) => state.live === job,
        busy: () => state.live !== null,
        end: (job) => {
            if (state.live === job) state.live = null;
        },
        cancel: () => {
            state.live = null;
            state.stop();
        },
    };
};
