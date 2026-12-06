import type { Rect, Size } from "../../lib/core/geometry.ts";
import { VIEW, type Camera } from "../../lib/board/camera.ts";
import type { Ddp } from "./ddp.ts";

/** A common laptop screen, taken for the window until Drawdy says its size. */
export const SCREEN_GUESS: Size = { width: 1280, height: 800 };

export const screenOf = async (ddp: Ddp): Promise<Size> => (await ddp.tryCall({ type: "command:dom:window-size" })) ?? SCREEN_GUESS;

export const viewportOf = async (ddp: Ddp): Promise<Rect | null> => (await ddp.tryCall({ type: "command:camera:get-viewport-rect" }))?.rect ?? null;

export const fly = (ddp: Ddp, camera: Camera, durationMs: number = VIEW.flightMs) =>
    ddp.tryCall({ type: "command:camera:fly-to-rect", req: { rect: camera.rect, flyDurationMs: durationMs, zoom: camera.zoom } });
