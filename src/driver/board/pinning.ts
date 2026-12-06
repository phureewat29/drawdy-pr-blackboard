import { plural } from "../../lib/core/text.ts";
import { planBoard, shiftPlan, type BoardPlan } from "../../lib/board/layout.ts";
import { inflate, type Point, type Rect } from "../../lib/core/geometry.ts";
import type { Review } from "../../lib/board/review.ts";
import { cornerAt, spotBeside, wantedRect } from "../../lib/board/placement.ts";
import { err, ok, type Result } from "../../lib/core/result.ts";
import { isNotNil } from "../../vendor/es-toolkit.ts";
import { viewportOf } from "../host/camera.ts";
import type { Ddp } from "../host/ddp.ts";
import { reviewElements } from "./elements.ts";
import { inWords, type Failure, type Refused } from "../report/failure.ts";
import type { Progress } from "../report/progress.ts";

export type Pinning = { ddp: Ddp; generateId: () => string };

/** Clearance kept around a new board, in canvas units. */
const MARGIN = 240;

/** Where a block shaped like `wanted` covers nothing, asking the canvas what lies there. */
const freeSpot = async (ddp: Ddp, wanted: Rect): Promise<Result<Point, Refused>> => {
    const inside = await ddp.call({ type: "command:scene:query-rect", req: { rect: inflate(wanted, MARGIN / 2), properties: ["type"] } });
    if (!inside.ok) return inside;
    if (inside.value.drawdyElements.length === 0) return ok({ x: wanted.x, y: wanted.y });
    const all = await ddp.call({ type: "command:scene:get-drawdy-elements", req: { properties: ["x", "y", "width", "height"] } });
    if (!all.ok) return all;
    const others = all.value.drawdyElements.map(({ x, y, width, height }) => (x === undefined || y === undefined ? null : { x, y, width: width ?? 0, height: height ?? 0 })).filter(isNotNil);
    return ok(spotBeside(wanted, others, MARGIN));
};

/** Where a plan's top-left goes: so its PR card's top-left lands on `corner`, else in free space near the camera. */
const placeAt = async (ddp: Ddp, plan: BoardPlan, corner?: Point): Promise<Result<Point, Refused>> => {
    const card = plan.pins.get("pr");
    if (corner && card) return ok(cornerAt(plan.bounds, card, corner));
    const { width, height } = plan.bounds;
    return freeSpot(ddp, wantedRect(await viewportOf(ddp), { width, height }));
};

/** Pins a review's board in one add call, so one undo removes it, and gives the ids it placed. */
export const pinBoard = async ({ ddp, generateId }: Pinning, review: Review, plan: BoardPlan | null, progress: Progress, corner?: Point): Promise<Result<string[], Failure>> => {
    progress.step("pin", "active", { label: `Pinning ${plural(review.pins.length, "card")}` });
    const board = plan ?? planBoard(review);
    const at = await placeAt(ddp, board, corner);
    if (!at.ok) return at;
    const elements = reviewElements(review, shiftPlan(board, at.value), generateId);
    const added = await ddp.call({ type: "command:scene:add-drawdy-elements", req: { elements } });
    if (!added.ok && added.error.type === "unauthorized") return added;
    if (!added.ok) {
        // The words shown drop Drawdy's own, which say what went wrong.
        console.error("[pr-blackboard]", added.error);
        return err(inWords("Couldn't pin the board. Try again."));
    }
    return ok(elements.map((e) => e.drawdyElementId));
};
