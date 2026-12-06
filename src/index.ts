import type { DriverModule } from "@drawdy/driver-protocol";
import { createRuntime, type Runtime } from "./driver/runtime.ts";

/** The runtime, once Drawdy has activated the driver: events before that are dropped. */
const driver: { runtime: Runtime | null } = { runtime: null };

export const activate: DriverModule["activate"] = async (args) => {
    driver.runtime = createRuntime(args);
    await driver.runtime.start();
};

export const onEvent: DriverModule["onEvent"] = async (event) => {
    await driver.runtime?.handle(event);
};
