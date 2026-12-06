import type { DomElementSchema, DrawdyElementSchema, DriverCommandIssuer, DriverCommandRequest, DriverCommandResponseFor, LineBinding, LineSchema } from "@drawdy/driver-protocol";
import { createDdp, type Handlers, type RequestOf } from "../driver/host/ddp.ts";
import { deferred } from "../lib/core/promises.ts";
import { isCardMark, markOf } from "../driver/board/elements.ts";
import { stringPath } from "../lib/board/curve.ts";
import { pathRect, type Rect } from "../lib/core/geometry.ts";
import { messageOf } from "../lib/core/text.ts";
import type { PanelView } from "../shared/protocol.ts";
import { driverMessage } from "../webview/messages.ts";
import { invariant, isPlainObject } from "../vendor/es-toolkit.ts";
import { present } from "./result.ts";
import { STYLING } from "./styling.ts";

type CommandType = DriverCommandRequest["type"];
type Point = [number, number];

export type HostElement = { schema: DrawdyElementSchema; rect: Rect };

/** The element ids of a board's cards by pin and of its strings by link, read from their marks as the navigator reads them. */
export const idsOf = (elements: readonly { drawdyElementId?: string; meta?: unknown }[]) => {
    const marks = elements.flatMap((e) => {
        const mark = markOf(e.meta);
        return mark && e.drawdyElementId ? [{ id: e.drawdyElementId, mark }] : [];
    });
    return {
        pinIds: new Map(marks.flatMap(({ id, mark }): [string, string][] => (isCardMark(mark) ? [[mark.pin, id]] : []))),
        linkIds: new Map(marks.flatMap(({ id, mark }): [string, string][] => (mark.part === "link" ? [[mark.link, id]] : []))),
    };
};

const pagesIn = (schema: DomElementSchema): string[] => {
    if (schema.type === "iframe") return "srcDoc" in schema.child ? [schema.child.srcDoc] : [];
    return "children" in schema ? (schema.children ?? []).flatMap(pagesIn) : [];
};

/** The page of the one iframe in a DOM schema: a card's, or the navigator's pane's. */
export const srcDocOf = (schema: DomElementSchema): string => {
    const [page, ...more] = pagesIn(schema);
    invariant(page !== undefined && more.length === 0, `expected one page in the schema, got ${more.length + (page === undefined ? 0 : 1)}`);
    return page;
};

/** The protocol error a handler throws with `{ cause: { type } }`: a runtime error for any other throw. */
const protocolTypeOf = (err: unknown): string => {
    const cause = err instanceof Error ? err.cause : undefined;
    return typeof cause === "object" && cause !== null && "type" in cause && typeof cause.type === "string" ? cause.type : "runtime";
};

/** Handlers for a kv-storage that keeps what it is given, Blobs included, as Drawdy's IndexedDB does. It keeps records only: anything else reads as nothing kept. */
export const keptStorage = (kept = new Map<string, unknown>()): Handlers => ({
    "command:kv-storage:get": (req) => {
        const got = kept.get(req.key);
        return isPlainObject(got) ? { got } : {};
    },
    "command:kv-storage:set": (req) => void kept.set(req.key, req.payload),
});

type Asked<K extends CommandType = CommandType> = { [P in K]: { type: P; req: RequestOf<P> } }[K];

type Log = { [P in CommandType]?: RequestOf<P>[] };

const logTo = <K extends CommandType>(log: { [P in K]?: RequestOf<P>[] }, type: K, req: RequestOf<K>) => {
    (log[type] ??= []).push(req);
};

/** The next command of a type that `when` picks, held until its gate opens. `when` is a method: kept by type, it is only asked of its own type's requests. */
type Hold = { when(req: unknown): boolean; gate: Promise<void> };

/**
 * A stand-in for Drawdy's host: it keeps the elements added to it, works out where bound strings run (through their
 * bend points), answers rect queries, and keeps a camera that `fly-to-rect` moves. Every call is recorded; any
 * command it doesn't know fails.
 */
export const fakeHost = (screen = { width: 1600, height: 1000 }, extra: Handlers = {}) => {
    const elements = new Map<string, HostElement>();
    /** Every command asked, in order: read a type's requests with `requestsOf`. */
    const calls: { type: CommandType; req: unknown }[] = [];
    const log: Log = {};
    const camera = { x: 0, y: 0, zoom: 1 };
    const holds = new Map<CommandType, Hold>();
    /** Commands Drawdy refuses, as it does one whose permission is off. */
    const refused = new Set<CommandType>();

    const anchor = (binding: LineBinding): Point | null => {
        const target = elements.get(binding.drawdyElementId);
        if (!target) return null;
        const r = target.rect;
        return [r.x + r.width * binding.anchorX, r.y + r.height * binding.anchorY];
    };
    const endOf = (binding: LineBinding | undefined, free: Point | undefined): Point => (binding ? (anchor(binding) ?? [0, 0]) : present(free, "a string's free end"));
    /** Where a string's points are now: `[start, end, ...bend]`, as Drawdy reports them. */
    const pointsOf = (e: LineSchema): Point[] => [endOf(e.startBinding, e.from), endOf(e.endBinding, e.to), ...(e.bend ?? [])];
    const curve = (e: LineSchema) => {
        const [start, end, ...bend] = pointsOf(e).map(([x, y]) => ({ x, y }));
        return stringPath(start, bend, end);
    };
    const cornerOf = (e: Exclude<DrawdyElementSchema, LineSchema>): Point => {
        if (e.type === "frame") return e.position;
        return "x" in e ? [e.x, e.y] : [0, 0];
    };
    const rectOf = (e: DrawdyElementSchema): Rect => {
        if (e.type === "arrow" || e.type === "line") return pathRect(curve(e));
        const [x, y] = cornerOf(e);
        return { x, y, width: e.width ?? 200, height: e.height ?? 40 };
    };
    const live = (binding: LineBinding | undefined) => (binding && elements.has(binding.drawdyElementId) ? binding : undefined);
    /** What Drawdy reports of a string beyond its rect: where it runs, and the cards it is still bound to. */
    const runOf = (e: DrawdyElementSchema) => (e.type === "arrow" ? { ...rectOf(e), points: pointsOf(e), startBinding: live(e.startBinding), endBinding: live(e.endBinding) } : {});
    const viewport = (): Rect => ({ x: -camera.x / camera.zoom, y: -camera.y / camera.zoom, width: screen.width / camera.zoom, height: screen.height / camera.zoom });
    const intersects = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

    const add = (...schemas: DrawdyElementSchema[]) => schemas.forEach((schema) => elements.set(schema.drawdyElementId, { schema, rect: rectOf(schema) }));
    const remove = (...ids: string[]) => ids.forEach((id) => elements.delete(id));

    const handlers = {
        "command:scene:add-drawdy-elements": (req) => void add(...req.elements),
        "command:scene:remove-drawdy-elements": (req) => {
            const existing = req.drawdyElementIds.filter((id) => elements.has(id));
            remove(...existing);
            return { removed: existing.length };
        },
        "command:scene:element-rects": (req) => ({
            rects: req.drawdyElementIds.filter((id) => elements.has(id)).map((id) => ({ drawdyElementId: id, rect: present(elements.get(id)).rect })),
        }),
        "command:scene:get-drawdy-elements": (req) => ({
            drawdyElements: [...elements].filter(([id]) => !req.drawdyElementIds || req.drawdyElementIds.includes(id)).map(([id, e]) => ({ id, meta: e.schema.meta, ...e.rect, ...runOf(e.schema) })),
        }),
        "command:scene:query-rect": (req) => ({
            drawdyElements: [...elements].filter(([, e]) => intersects(e.schema.type === "arrow" ? rectOf(e.schema) : e.rect, req.rect)).map(([id, e]) => ({ id, ...e.rect })),
        }),
        "command:scene:clear-selection": () => undefined,
        "command:dom:window-size": () => screen,
        "command:dom:upsert-floating-element": () => ({ created: true }),
        "command:dom:update-floating-element": () => undefined,
        "command:dom:remove-floating-element": () => ({ removed: true }),
        "command:subscription:remove": () => ({ removed: true }),
        "command:camera:get-viewport-rect": () => ({ rect: viewport() }),
        "command:camera:get-info": () => ({ ...camera }),
        "command:camera:canvas-to-screen": (req) => ({ x: camera.x + req.x * camera.zoom, y: camera.y + req.y * camera.zoom }),
        "command:camera:fly-to-rect": (req) => {
            camera.zoom = Math.min(req.zoom, screen.width / req.rect.width, screen.height / req.rect.height);
            camera.x = -req.rect.x * camera.zoom;
            camera.y = -req.rect.y * camera.zoom;
            return undefined;
        },
    } satisfies Handlers;
    /** Each command's answer, `extra`'s over this host's own. */
    const table: Handlers = { ...handlers, ...extra };

    const answer = async <K extends CommandType>({ type, req }: Asked<K>) => {
        calls.push({ type, req });
        logTo(log, type, req);
        const held = holds.get(type);
        if (held?.when(req)) {
            holds.delete(type);
            await held.gate;
        }
        if (refused.has(type)) throw new Error("Permission denied", { cause: { type: "unauthorized" } });
        const handler = table[type];
        if (handler) return handler(req);
        if (type.startsWith("subscription:")) return { subscriptionId: type };
        throw new Error(`unexpected command ${type}`);
    };
    /** Drawdy's command channel over this host, as a driver's `activate` gets it: a command that throws answers with a protocol error. */
    function issueCommand<R extends DriverCommandRequest>(request: R): Promise<DriverCommandResponseFor<R>>;
    function issueCommand<K extends CommandType>(request: Asked<K>): Promise<unknown> {
        return answer(request).then(
            (value) => ({ ...request, res: { value } }),
            (err: unknown) => ({ ...request, res: { error: { type: protocolTypeOf(err), message: messageOf(err) } } })
        );
    }
    const issue: DriverCommandIssuer = issueCommand;
    /** The driver's own client over that channel: a refusal reaches the driver as Drawdy's would. */
    const ddp = createDdp(issue, "test");

    const requestsOf = <T extends CommandType>(type: T): RequestOf<T>[] => [...(log[type] ?? [])];
    const views = (): PanelView[] => requestsOf("command:webview:post-message").flatMap(({ message }) => {
        const read = driverMessage(message);
        return read?.type === "view" ? [read.view] : [];
    });
    const marks = () =>
        [...elements].flatMap(([id, e]) => {
            const mark = markOf(e.schema.meta);
            return mark ? [{ id, mark, schema: e.schema, rect: e.rect }] : [];
        });
    /** Where a string runs now, as Drawdy draws it. */
    const pathOf = (id: string) => {
        const { schema } = present(elements.get(id), `string ${id}`);
        invariant(schema.type === "arrow" || schema.type === "line", `${id} is a string`);
        return curve(schema);
    };
    /** Holds the next `type` command that `when` picks back until the returned function is called: it answers then, as it would have. */
    const holdNext = <T extends CommandType>(type: T, when: (req: RequestOf<T>) => boolean = () => true): (() => void) => {
        const gate = deferred<void>();
        holds.set(type, { when, gate: gate.promise });
        return () => gate.resolve();
    };
    /** Refuses every command of these types until the returned function is called. */
    const refuse = (...types: CommandType[]): (() => void) => {
        types.forEach((type) => refused.add(type));
        return () => types.forEach((type) => refused.delete(type));
    };
    /** Keeps elements as another host kept them: a board a reload finds. */
    const adopt = (...kept: [string, HostElement][]) => kept.forEach(([id, e]) => elements.set(id, e));

    return { ddp, issueCommand: issue, calls, requestsOf, views, marks, elements, camera, screen, styling: STYLING.dark, add, remove, adopt, pathOf, holdNext, refuse };
};
