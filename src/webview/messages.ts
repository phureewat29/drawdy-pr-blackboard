/** Plain type guards: the panel's bundle carries no schema library. */

import type { DriverToWebview, Example, PanelView } from "../shared/protocol.ts";
import { attempt } from "../vendor/es-toolkit.ts";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const isSegment = (value: unknown) => isRecord(value) && typeof value.text === "string" && typeof value.code === "boolean";

const isExample = (value: unknown): value is Example =>
    isRecord(value) && typeof value.url === "string" && typeof value.shortRef === "string" && typeof value.colour === "string" && Array.isArray(value.title) && value.title.every(isSegment);

export const examplesOf = (json: string | null | undefined): Example[] => {
    const [, parsed] = attempt((): unknown => JSON.parse(json || "[]"));
    return Array.isArray(parsed) ? parsed.filter(isExample) : [];
};

// A table, so the compiler holds it to the protocol's phases both ways.
const PHASES: Record<PanelView["phase"], true> = { start: true, repo: true, token: true, loading: true, reading: true };

// Only the phase is checked: the rest comes from this extension's own driver.
const isView = (value: unknown): value is PanelView => isRecord(value) && typeof value.phase === "string" && Object.hasOwn(PHASES, value.phase);

export const driverMessage = (raw: unknown): DriverToWebview | null => {
    if (!isRecord(raw)) return null;
    if (raw.type === "theme" && typeof raw.css === "string") return { type: "theme", css: raw.css };
    return raw.type === "view" && isView(raw.view) ? { type: "view", view: raw.view } : null;
};
