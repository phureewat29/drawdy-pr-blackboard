import type { PanelError, PanelView } from "../shared/protocol.ts";

export type Phase = PanelView["phase"];

type Views = { [V in PanelView as V["phase"]]: V };

export type PerScreen<R, Rest extends unknown[] = []> = { [P in Phase]: (view: Views[P], ...rest: Rest) => R };

// `phase` is passed apart from `view` so TypeScript pairs each entry with its own view.
export const forScreen = <P extends Phase, R, Rest extends unknown[]>(table: PerScreen<R, Rest>, phase: P, view: Views[P], ...rest: Rest): R => table[phase](view, ...rest);

/** A board control that asks first. */
export type Control = "rebuild" | "clear";

export type Act =
    | "open"
    | "repo"
    | "more"
    | "reload"
    | "token"
    | "back"
    | "clear-field"
    | "dismiss"
    | "copy"
    | "notes"
    | "guide"
    | "topic"
    | "save"
    | "replace"
    | "steps"
    | "remove"
    | "remove-yes"
    | "remove-no"
    | "rebuild"
    | "clear"
    | "yes"
    | "no"
    | "overview"
    | "description"
    | "previous"
    | "next"
    | "view-file"
    | "follow";

type TokenUi = { replacing: boolean; steps: boolean; guide: boolean; removing: boolean; removed: boolean; topics: readonly string[] };

export type Ui = {
    /** The start view's field. */
    text: string;
    /** The repository view's field, and the repository it filters. */
    filter: string;
    filterOf: string | null;
    /** The words of the error the reader typed past or dismissed: hidden until another arrives. */
    dismissed: string | null;
    /** The list row holding the list's one Tab stop, by its key. */
    rove: string | null;
    /** Each PR's warnings open or shut, by where they show and the PR's `shortRef`. */
    notes: Readonly<Record<string, boolean>>;
    /**
     * An open confirm, asked on one PR by its `shortRef`, so ✓ never acts on a board the question didn't name; `from`,
     * the id of the button that opened it, which takes focus back when it closes.
     */
    asking: { control: Control; on: string; from: string } | null;
    /** The control just pressed: off until the driver's next view. */
    pressed: Control | null;
    /** How the screen came in: deeper slides in from the right, back from the left. */
    enter: "deeper" | "back" | null;
    token: TokenUi;
    /** Per screen, the control the reader left it by: focus returns there when the screen comes back. */
    openers: Partial<Record<Phase, string>>;
    /** After Clear or saving a token, the next start or repository view focuses its field. */
    focusField: boolean;
    /** The copy button just pressed, until `ends` fires: `done`, copied, else the copy key's hint shows. */
    copied: { id: string; done: boolean; ends: ReturnType<typeof setTimeout> } | null;
};

export const TOKEN_START: TokenUi = { replacing: false, steps: false, guide: false, removing: false, removed: false, topics: ["create"] };

export const INITIAL_UI: Ui = {
    text: "",
    filter: "",
    filterOf: null,
    dismissed: null,
    rove: null,
    notes: {},
    asking: null,
    pressed: null,
    enter: null,
    token: TOKEN_START,
    openers: {},
    focusField: false,
    copied: null,
};

export const errorShown = (view: PanelView, ui: Ui): PanelError | null => (view.error && view.error.text !== ui.dismissed ? view.error : null);

export const repoKey = (view: PanelView): string | null => (view.phase === "repo" ? `${view.repo.owner}/${view.repo.name}` : null);

export const fieldText = (view: PanelView | null, ui: Ui): string => (view?.phase === "repo" ? ui.filter : ui.text);
