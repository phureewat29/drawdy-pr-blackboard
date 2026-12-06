import type { DrawdyWebviewApi } from "@drawdy/driver-protocol";

declare global {
    /** Drawdy injects it at runtime; call it once. */
    function acquireDrawdyApi(): DrawdyWebviewApi;
}

export {};
