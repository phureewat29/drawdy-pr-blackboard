/** Every panel message but `ready` is the reader's next action: the error on show is dismissed first. */

import type { WebviewToDriver } from "../shared/protocol.ts";
import type { Access } from "./github/access.ts";
import type { Opener } from "./tasks/opener.ts";
import type { serial } from "../lib/core/promises.ts";
import { clearBoard, rebuildBoard, type BoardActionDeps } from "./tasks/board-actions.ts";
import type { Repos } from "./github/repos.ts";

type Messages = { [M in WebviewToDriver as M["type"]]: M };

type Handlers = { [T in keyof Messages]: (message: Messages[T]) => void };

/** The table types each handler by its message, so one call needs no narrowing. */
const dispatch = <T extends keyof Messages>(handlers: Handlers, type: T, message: Messages[T]) => handlers[type](message);

type MessageDeps = BoardActionDeps & {
    access: Access;
    /** GitHub's request count starts again: the token changed. */
    forget: () => void;
    repos: Repos;
    opener: Opener;
    queue: ReturnType<typeof serial>;
};

export const panelMessages = (deps: MessageDeps): ((message: WebviewToDriver) => void) => {
    const { access, forget, repos, screens, opener, navigator, queue } = deps;

    /**
     * A token to use: its repositories are read again, and the PR whose open failed opens again. Without one,
     * `landing` shows the start view, the repositories loading.
     */
    const useToken = (landing: boolean) => {
        forget();
        repos.clear();
        const again = screens.takeResume();
        if (again) return void queue(() => opener.openPr(again, screens.here()));
        void screens.safely(repos.reload, "list");
        if (landing) screens.toStart();
    };

    /**
     * The token view reads the store each time it opens, so Check again (after signing in) keeps where it came from.
     * A token this device didn't know, saved on another device or kept while signed out, opens the PR waiting at once:
     * GitHub shows a token only once.
     */
    const openTokenView = async () => {
        const before = access.view().state;
        screens.openToken();
        await access.load();
        if (screens.phase() !== "token" || access.view().state !== "saved") return;
        // The saved token's card says how many repositories it sees.
        if (before === "saved") void screens.safely(() => repos.refresh(), "list");
        else useToken(false);
    };

    // Back may have left the token view while GitHub checked the token: the screen on show then stays.
    const saveToken = async (token: string) => {
        if (await access.save(token)) useToken(screens.phase() === "token");
    };

    const removeToken = async () => {
        await access.remove();
        forget();
        if (access.view().state === "none") repos.clear();
    };

    /**
     * Back, to each screen's parent. An open or a pick-up under way is cancelled first: nothing is pinned, and nothing
     * lands over where the reader went. The token view goes back to the open it was opened over, which goes on. Read
     * all closes; the board stays.
     */
    const back = async () => {
        if (screens.phase() !== "token") opener.cancel();
        screens.back();
        await navigator.closePopover();
    };

    /** Try again or Check again: the key store, when the token can't be used, else on the list on screen, the request that failed. */
    const reload = async () => {
        if (screens.phase() === "token") return openTokenView();
        if (screens.phase() === "repo") return repos.retry("repo");
        const state = access.view().state;
        if (state === "signed-out" || state === "denied") await access.load();
        return repos.retry("repos");
    };

    const handlers = {
        ready: () => {
            screens.push();
            void screens.safely(async () => {
                await access.start();
                void screens.safely(() => repos.refresh(), "list");
                screens.push();
            });
        },
        open: (message) => {
            const parent = screens.here();
            void queue(() => opener.openPr(message.url, parent));
        },
        repo: (message) => screens.toRepo(message.owner, message.name),
        more: (message) => void screens.safely(() => repos.more(message.list), "list"),
        reload: () => void screens.safely(reload, "list"),
        follow: (message) => void screens.safely(() => navigator.follow(message.link)),
        rebuild: () => void rebuildBoard(deps),
        clear: () => void screens.safely(() => clearBoard(deps)),
        token: () => void screens.safely(openTokenView),
        back: () => void screens.safely(back),
        "save-token": (message) => void screens.safely(() => saveToken(message.token)),
        "remove-token": () => void screens.safely(removeToken),
        next: () => void screens.safely(navigator.next),
        previous: () => void screens.safely(navigator.previous),
        overview: () => void screens.safely(navigator.overview),
        description: () => void screens.safely(navigator.description),
        "view-file": () => void screens.safely(() => navigator.viewFile()),
        close: () => void screens.safely(navigator.closePopover),
    } satisfies Handlers;

    return (message) => {
        if (message.type !== "ready") screens.dismiss();
        dispatch(handlers, message.type, message);
    };
};
