import type { DriverCommand, DriverCommandIssuer, DriverCommandRequest } from "@drawdy/driver-protocol";
import { err, ok, resultOf, type Result } from "../../lib/core/result.ts";
import { messageOf } from "../../lib/core/text.ts";
import type { Refused } from "../report/failure.ts";

type CommandType = DriverCommand["type"];
type CommandOf<T extends CommandType> = Extract<DriverCommand, { type: T }>;
export type RequestOf<T extends CommandType> = CommandOf<T> extends { req: infer R } ? R : undefined;
type ValueOf<T extends CommandType> = Extract<CommandOf<T>["res"], { error?: never }>["value"];

/** How a stand-in host answers each command it knows: typed by the protocol, so one it has drifted from fails to compile. */
export type Handlers = { [T in CommandType]?: (req: RequestOf<T>) => ValueOf<T> | Promise<ValueOf<T>> };

type WithoutIds<C> = C extends DriverCommandRequest ? Omit<C, "driverId" | "requestId"> : never;

/** A command as the driver asks for it, `{ type, req }`: the channel adds the ids. */
type Ask = WithoutIds<DriverCommandRequest>;

export type Ddp = {
    call: <A extends Ask>(ask: A) => Promise<Result<ValueOf<A["type"]>, Refused>>;
    /** Like `call`, but a refusal is logged here and comes back as null. */
    tryCall: <A extends Ask>(ask: A) => Promise<ValueOf<A["type"]> | null>;
};

export const createDdp = (issueCommand: DriverCommandIssuer, driverId: string): Ddp => {
    const issued = { count: 0 };
    const call = async <A extends Ask>(ask: A): Promise<Result<ValueOf<A["type"]>, Refused>> => {
        // A host that throws is refused as a runtime error, as Drawdy answers its own.
        const answer = await resultOf(() => issueCommand({ ...ask, driverId, requestId: String(issued.count++) }));
        if (!answer.ok) return err({ kind: "refused", command: ask.type, type: "runtime", message: messageOf(answer.error) });
        const { res } = answer.value;
        if (res.error) return err({ kind: "refused", command: ask.type, type: res.error.type, message: res.error.message ?? res.error.type });
        return ok(res.value);
    };
    const tryCall = async <A extends Ask>(ask: A): Promise<ValueOf<A["type"]> | null> => {
        const called = await call(ask);
        if (called.ok) return called.value;
        console.warn("[pr-blackboard] Drawdy refused a command", called.error);
        return null;
    };
    return { call, tryCall };
};
