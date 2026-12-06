/**
 * Read all: a pane on the board beside its card. A floating element sits in screen space, so each camera move places
 * it again; it watches camera moves and window resizes while open.
 */

import type { DomElementSchema } from "@drawdy/driver-protocol";
import type { ReadAllPage } from "../../lib/board/card.ts";
import { PALETTES, type Theme } from "../../lib/board/palette.ts";
import { serial } from "../../lib/core/promises.ts";
import { delay } from "../../vendor/es-toolkit.ts";
import type { Point, Rect, Size } from "../../lib/core/geometry.ts";
import { VIEW, dragLimit, readAllCamera, readAllFrame, readAllRect } from "../../lib/board/camera.ts";
import { icon } from "../../lib/render/icons.ts";
import type { Result } from "../../lib/core/result.ts";
import { fly, SCREEN_GUESS, screenOf, viewportOf } from "../host/camera.ts";
import type { Ddp } from "../host/ddp.ts";
import { DONE, type Refused } from "../report/failure.ts";

const POPOVER_ID = "pr-blackboard:read-all";
/** The pane inside the clip has an id of its own, so Drawdy keeps the same element, iframe and all, from one schema to the next. */
const PANE_ID = "pr-blackboard:read-all:pane";
const BUTTON_SIZE = 32;
const ICON_SIZE = 16;
/** From the pane's top and right edges to `✕`: level with the middle of the page's 56 px header. */
const BUTTON_INSET = 12;

export const CLOSE_BUTTON = "pr-blackboard:read-all:close";
export const DRAG_HANDLE = "pr-blackboard:read-all:handle";

export type PopoverContent = ReadAllPage & { pin: string };

/** Where the camera is: a `camera:moved-rapid` body, or `camera:get-info`. */
type CameraAt = { x: number; y: number; zoom: number };

/** A `dom:drag` body. */
type Drag = { type: "dragStart" | "dragging" | "dragEnd"; domElementId: string; position: { canvasSpace: Point } };

type Colours = (typeof PALETTES)[Theme];

export type Popover = {
    /** Opens beside `card`, or replaces what it shows. */
    open: (card: Rect, content: PopoverContent) => Promise<Result<void, Refused>>;
    follow: (camera: CameraAt) => void;
    drag: (event: Drag) => void;
    resize: (screen: Size) => void;
    /** Draws the frame again in Drawdy's current theme: the page follows the theme by itself. */
    retheme: () => void;
    close: () => Promise<void>;
    shown: () => PopoverContent | null;
};

const closeButton = (colours: Colours): DomElementSchema => ({
    type: "button",
    domId: CLOSE_BUTTON,
    styles: {
        width: [BUTTON_SIZE, "px"],
        height: [BUTTON_SIZE, "px"],
        borderRadius: [8, "px"],
        cursor: "pointer",
        padding: [(BUTTON_SIZE - ICON_SIZE) / 2, "px"],
        transform: `translate(-${BUTTON_INSET}px, ${BUTTON_INSET}px)`,
        hover: { backgroundColor: colours.line },
    },
    // A schema has no SVG of its own; an image of one draws the icon, stroked in the theme's ink.
    children: [{ type: "image", child: `data:image/svg+xml,${encodeURIComponent(icon("x", ICON_SIZE, colours.ink))}`, styles: { width: [ICON_SIZE, "px"], height: [ICON_SIZE, "px"] } }],
});

/** The header left of `✕`, a box of its own over the page's header: Drawdy reports drags by an element's id. Its transform draws it above the iframe. */
const dragHandle = (colours: Colours, width: number, grabbing: boolean): DomElementSchema => ({
    type: "box",
    domId: DRAG_HANDLE,
    styles: {
        width: [width, "px"],
        height: [VIEW.readAll.header, "px"],
        transform: "translate(0px, 0px)",
        cursor: grabbing ? "grabbing" : "grab",
        pointerEvents: "auto",
        hover: { backgroundColor: colours.hover },
    },
});

/**
 * A box over the usable view clips the pane, so it slides under Drawdy's toolbar and the panel as the cards do. The
 * drag handle and `✕` are schema elements, since only those report drags and clicks: they come first, in a row of no
 * height, and their transforms draw them above the iframe.
 */
export const popoverSchema = (content: PopoverContent, theme: Theme, size: Size, frame: { clip: Rect; transform: string }, grabbing = false): DomElementSchema => {
    const colours = PALETTES[theme];
    return {
        type: "box",
        styles: { width: [frame.clip.width, "px"], height: [frame.clip.height, "px"], overflow: "hidden", pointerEvents: "none" },
        children: [
            {
                type: "column",
                domId: PANE_ID,
                styles: {
                    width: [size.width, "px"],
                    height: [size.height, "px"],
                    backgroundColor: colours.bg,
                    // The cards' faintest ink, not their frame: a card under the pane must not read as more of it.
                    borderColor: colours.ink3,
                    borderWidth: [1, "px"],
                    borderType: "solid",
                    borderRadius: [12, "px"],
                    overflow: "hidden",
                    pointerEvents: "auto",
                    transform: frame.transform,
                    gap: 0,
                },
                children: [
                    {
                        type: "row",
                        styles: { width: [100, "%"], height: [0, "px"], overflow: "visible", mainAxisAlignment: "between", crossAxisAlignment: "start" },
                        children: [dragHandle(colours, size.width - 2 - VIEW.readAll.close, grabbing), closeButton(colours)],
                    },
                    {
                        type: "iframe",
                        child: { srcDoc: content.html },
                        styles: { width: [100, "%"], height: [size.height - 2, "px"], borderWidth: [0, "px"], pointerEvents: "auto" },
                    },
                ],
            },
        ],
    };
};

/** Read all while open; `pane` is in canvas units. */
type Open = { content: PopoverContent; pane: Rect; dragging: { from: Point; at: Point } | null; watching: Promise<string[]> };

/** Where the board is on screen: the window, the camera, and where the canvas container starts (screen = offset + camera + canvas × zoom). */
type View = { screen: Size; camera: CameraAt; offset: Point };

type PopoverState = View & { open: Open | null };

const toScreen = ({ camera, offset }: View, p: Point): Point => ({ x: offset.x + camera.x + p.x * camera.zoom, y: offset.y + camera.y + p.y * camera.zoom });

/** The pane after a drag event: it moves on the board with the pointer, its header kept where it can be grabbed again (`dragLimit`). Null when no drag is under way. */
const dragged = (open: Open, event: Drag, view: View): Open | null => {
    const { pane } = open;
    const pointer = event.position.canvasSpace;
    const dragging = event.type === "dragStart" ? { from: pointer, at: { x: pane.x, y: pane.y } } : open.dragging;
    if (!dragging) return null;
    const { camera, offset } = view;
    const wanted = toScreen(view, { x: dragging.at.x + pointer.x - dragging.from.x, y: dragging.at.y + pointer.y - dragging.from.y });
    const kept = dragLimit(wanted, { width: (pane.width - VIEW.readAll.close) * camera.zoom, height: VIEW.readAll.header * camera.zoom }, view.screen);
    return {
        ...open,
        pane: { ...pane, x: (kept.x - offset.x - camera.x) / camera.zoom, y: (kept.y - offset.y - camera.y) / camera.zoom },
        dragging: event.type === "dragEnd" ? null : dragging,
    };
};

export const createPopover = (deps: { ddp: Ddp; theme: () => Theme }): Popover => {
    const { ddp, theme } = deps;
    const state: PopoverState = { open: null, screen: SCREEN_GUESS, camera: { x: 0, y: 0, zoom: 1 }, offset: { x: 0, y: 0 } };

    const learn = async (at: Point): Promise<Result<void, Refused>> => {
        const [info, corner, size] = await Promise.all([
            ddp.call({ type: "command:camera:get-info" }),
            ddp.call({ type: "command:camera:canvas-to-screen", req: { x: at.x, y: at.y } }),
            ddp.tryCall({ type: "command:dom:window-size" }),
        ]);
        state.screen = size ?? state.screen;
        if (!info.ok) return info;
        if (!corner.ok) return corner;
        state.camera = info.value;
        state.offset = { x: corner.value.x - info.value.x - at.x * info.value.zoom, y: corner.value.y - info.value.y - at.y * info.value.zoom };
        return DONE;
    };

    const placement = ({ content, pane, dragging }: Omit<Open, "watching">) => {
        const frame = readAllFrame(toScreen(state, pane), state.camera.zoom, pane, state.screen);
        return { domId: POPOVER_ID, position: { x: frame.clip.x, y: frame.clip.y }, schema: popoverSchema(content, theme(), pane, frame, dragging !== null) };
    };

    const close = async () => {
        const was = state.open;
        if (!was) return;
        state.open = null;
        await ddp.tryCall({ type: "command:dom:remove-floating-element", req: { domId: POPOVER_ID } });
        for (const id of await was.watching) await ddp.tryCall({ type: "command:subscription:remove", req: { subscriptionId: id } });
    };

    // Opening, replacing and closing run one at a time, so a page that took longer to open never lands over a newer one.
    const queue = serial();

    /** When the zoom is outside 0.8 to 1, or the card's right 240 and the pane don't fit the usable view, the camera first flies to them. */
    const bringIntoView = async (card: Rect, wanted: Rect) => {
        const [size, viewport] = await Promise.all([screenOf(ddp), viewportOf(ddp)]);
        const flight = readAllCamera(card, wanted, size, viewport);
        if (!flight) return;
        await fly(ddp, flight);
        await delay(VIEW.flightMs + 20);
    };

    const watch = (): Promise<string[]> =>
        Promise.all([ddp.tryCall({ type: "subscription:camera:moved-rapid" }), ddp.tryCall({ type: "subscription:dom:screen-resized" })]).then((subs) => subs.flatMap((s) => (s ? [s.subscriptionId] : [])));

    /** A new page for the card already shown keeps the pane where it is, dragged or not. */
    const show = async (card: Rect, content: PopoverContent): Promise<Result<void, Refused>> => {
        const wanted = readAllRect(card, content.height(VIEW.readAll.width));
        const { open } = state;
        const kept = open?.content.pin === content.pin ? open.pane : null;
        const pane = kept ? { ...kept, height: wanted.height } : wanted;
        if (!kept) await bringIntoView(card, wanted);
        const learned = await learn(pane);
        if (!learned.ok) return learned;
        // Overlay, not Drawdy's popover kind: that one stays where it first opened, and avoids collisions.
        const placed = await ddp.call({ type: "command:dom:upsert-floating-element", req: { ...placement({ content, pane, dragging: state.open?.dragging ?? null }), barrierDismissible: false, asPopover: false } });
        if (!placed.ok) return placed;
        state.open = { content, pane, dragging: state.open?.dragging ?? null, watching: state.open?.watching ?? watch() };
        return DONE;
    };

    // Camera moves and drags come many times a second: one placement at a time, then one more with the latest state.
    const drawing = { running: false, again: false };
    const draw = async () => {
        while (drawing.again && state.open) {
            drawing.again = false;
            const placed = await ddp.tryCall({ type: "command:dom:update-floating-element", req: placement(state.open) });
            // Gone from the page: Drawdy reloaded the extension, say.
            if (placed === null) void queue(close);
        }
        drawing.running = false;
    };
    const redraw = () => {
        drawing.again = true;
        if (drawing.running) return;
        drawing.running = true;
        void draw();
    };

    const follow = (next: CameraAt) => {
        if (!state.open) return;
        state.camera = next;
        redraw();
    };

    const drag = (event: Drag) => {
        if (!state.open || event.domElementId !== DRAG_HANDLE) return;
        const next = dragged(state.open, event, state);
        if (!next) return;
        state.open = next;
        redraw();
    };

    const resize = (next: Size) => {
        state.screen = next;
        if (state.open) redraw();
    };

    const retheme = () => {
        if (state.open) redraw();
    };

    return { open: (card, content) => queue(() => show(card, content)), follow, drag, resize, retheme, close: () => queue(close), shown: () => state.open?.content ?? null };
};
