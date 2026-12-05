import type { PrState } from "../github/github.ts";

export type Theme = "light" | "dark";

const LIGHT = {
    bg: "#ffffff", bg2: "#f4f4f5", ink: "#18181b", ink2: "#52525b", ink3: "#8a8a93", line: "#e4e4e7", hover: "rgb(24 24 27 / .05)",
    "add-bg": "#e6ffec", "add-gut": "#ccffd8", add: "#1a7f37", "del-bg": "#ffebe9", "del-gut": "#ffd7d5", del: "#c4232e",
    "add-mark": "#abf2bc", "del-mark": "rgb(255 129 130 / .4)", blue: "#4a6ee0",
    k: "#cf222e", s: "#0a3069", n: "#0550ae", c: "#59636e", f: "#8250df", t: "#953800",
    "md-link": "#0969da", "md-code-bg": "#f6f8fa", "md-border": "#d1d9e0",
};

// Each key is also a CSS variable of the same name: `--add-bg`.
export type Palette = Record<keyof typeof LIGHT, string>;

// Diff, syntax and Markdown colours are GitHub's (Primer), so code reads as it does on GitHub.
export const PALETTES: Record<Theme, Palette> = {
    light: LIGHT,
    dark: {
        bg: "#1f1f23", bg2: "#27272b", ink: "#f4f4f5", ink2: "#b4b4bc", ink3: "#85858f", line: "#34343a", hover: "rgb(255 255 255 / .06)",
        "add-bg": "rgb(46 160 67 / .15)", "add-gut": "rgb(63 185 80 / .3)", add: "#5bd178", "del-bg": "rgb(248 81 73 / .1)", "del-gut": "rgb(248 81 73 / .3)", del: "#ff8079",
        "add-mark": "rgb(46 160 67 / .4)", "del-mark": "rgb(248 81 73 / .4)", blue: "#8aa4ff",
        k: "#ff7b72", s: "#a5d6ff", n: "#79c0ff", c: "#9198a1", f: "#d2a8ff", t: "#ffa657",
        "md-link": "#4493f8", "md-code-bg": "#151b23", "md-border": "#3d444d",
    },
};

// GitHub's, under white text in either theme.
export const STATE_COLOURS: Record<PrState, string> = { open: "#1a7f37", draft: "#6e7781", merged: "#8250df", closed: "#cf222e" };

/**
 * Okabe-Ito's hues, darkened where too light, and a violet, so each reads on Drawdy's light canvas (#f4f4f5, 2.7:1 or
 * more) and dark one (#18181b, 3.4:1 or more), which draws them as given. The violet, which most strings get, reads
 * best on both (3.9:1 and 4.2:1). The hues that differ most, for colour-blind readers too, come next. None is the
 * cards' diff green or red.
 */
export const STRING_COLOURS = ["#9163d5", "#da7f00", "#009E73", "#0072B2", "#CC79A7", "#a79300", "#D55E00", "#29a1c1"] as const;

/**
 * `STRING_COLOURS` as the panel's 12 px text on `#ffffff` and `#27272a`: the string's own colour where it reaches 4.6:1,
 * else the nearest OKLCH lightness that does, hue kept. No two sit closer than the board's two closest strings (orange
 * and vermillion, 0.075 in OKLab), so a name stays nearer its own string than another's.
 */
export const STRING_TEXT: Record<Theme, readonly string[]> = {
    light: ["#8b5dcf", "#ad6300", "#038561", "#0267a1", "#aa5b88", "#867500", "#a14500", "#017f9c"],
    dark: ["#a578ec", "#ea8e24", "#11a377", "#3a96d8", "#cc79a7", "#a79300", "#e56c1f", "#3dafd0"],
};
