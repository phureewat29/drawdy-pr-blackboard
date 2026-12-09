/** A click never moves the camera to the card clicked. */

import { foldAt, onRow } from "../../lib/board/card.ts";
import { distanceToPath } from "../../lib/board/curve.ts";
import type { Point } from "../../lib/core/geometry.ts";
import { ok, type Result } from "../../lib/core/result.ts";
import { markedAmong, type Clicked, type Index } from "./board.ts";
import type { Ddp } from "../host/ddp.ts";
import { DRAWDY_DRAG_BAR, isCardMark, type CardMark } from "./elements.ts";
import { DONE, type Done, type Failure, type Refused } from "../report/failure.ts";
import type { Panes } from "./panes.ts";
import type { Popover } from "./popover.ts";

/** How near a click must come to a string to count, in screen pixels. */
const STRING_REACH = 10;

type ClickPlace = {
    switchTo: (key: string, sha: string) => Promise<void>;
    current: () => string | null;
    /** Makes a clicked card current, the camera where it is. */
    clicked: (pin: string) => void;
    /** The board's index, read again when it lacks `id`. */
    ensureIndex: (id?: string) => Promise<Result<Index | null, Refused>>;
    follow: (link: string) => Promise<Done>;
    deselect: () => Promise<unknown>;
};

type OnCard = Clicked & { mark: CardMark };

const onCard = (c: Clicked): c is OnCard => isCardMark(c.mark);

type ClickDeps = { ddp: Ddp; popover: Pick<Popover, "close">; panes: Pick<Panes, "readAll" | "fullFile">; place: ClickPlace };

/**
 * How far down a clicked card's page a point is, in the card's own units: a resized card scales, it does not reflow. A
 * card from before its frame was lifted shows its page below Drawdy's drag bar.
 */
const localY = (c: OnCard, y: number): number => (y - c.rect.y) * ((c.mark.height ?? c.rect.height) / (c.rect.height || 1)) - (c.mark.lifted ? 0 : DRAWDY_DRAG_BAR);

/** Follows a click: false when no clicked element is PR Blackboard's. */
export const createClicks = ({ ddp, popover, panes, place }: ClickDeps): ((ids: readonly string[], at: Point) => Promise<Result<boolean, Failure>>) => {
    const clickCard = async (card: OnCard, at: Point): Promise<Done> => {
        const { pr, sha, pin, folds, full } = card.mark;
        await place.switchTo(pr, sha);
        if (pin !== place.current()) await popover.close();
        place.clicked(pin);
        const y = localY(card, at.y);
        const fold = foldAt(folds ?? [], y);
        const whole = full !== undefined && onRow(full, y);
        if (!fold && !whole) return DONE;
        // These rows read like links: the card the click selected goes, and so does its toolbar over the board.
        await place.deselect();
        return fold ? panes.readAll(pin, fold[1] || null, card.rect) : panes.fullFile(pin, card.rect);
    };

    /** A click lands in a string's box; it counts only near the curve itself. */
    const missesCurve = async (string: Clicked, at: Point): Promise<boolean> => {
        const info = await ddp.tryCall({ type: "command:camera:get-info" });
        return !string.path || distanceToPath(at, string.path) > STRING_REACH / (info?.zoom ?? 1);
    };

    const clickOn = async (clicked: readonly Clicked[], at: Point): Promise<Done> => {
        const card = clicked.find(onCard);
        if (card) return clickCard(card, at);
        const label = clicked.find((c) => c.mark.part === "label");
        const string = clicked.find((c) => c.mark.part === "link");
        const hit = label ?? string;
        if (!hit || isCardMark(hit.mark)) return DONE;
        if (!label && string && (await missesCurve(string, at))) return DONE;
        await place.switchTo(hit.mark.pr, hit.mark.sha);
        const indexed = await place.ensureIndex(hit.id);
        return indexed.ok ? place.follow(hit.mark.link) : indexed;
    };

    return async (ids, at) => {
        const clicked = await markedAmong(ddp, ids);
        if (clicked.length === 0) return ok(false);
        const done = await clickOn(clicked, at);
        return done.ok ? ok(true) : done;
    };
};
