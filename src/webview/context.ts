import type { PanelView } from "../shared/protocol.ts";
import type { Ui } from "./ui.ts";

/** Requests the panel waits on: each flag is cleared by the first view that answers it. */
export type Waiting = {
    saving: boolean;
    /** The token given while the key store loads: it goes once the store has. */
    queued: string | null;
    /** Check again pressed in the token view. */
    rechecking: boolean;
    removing: boolean;
    loading: boolean;
    /** A failed open on show: its first action takes focus once. */
    failure: boolean;
    /** The token's state as the token view opened. */
    arrivedWith: PanelView["access"]["state"];
};

export type PanelState = { view: PanelView | null; ui: Ui; waiting: Waiting };

export type PanelContext = {
    root: HTMLElement;
    doc: Document;
    screen: HTMLElement;
    /** The live region. */
    status: HTMLElement;
    state: PanelState;
    /** ⌘C or Ctrl+C. */
    copyKey: string;
};
