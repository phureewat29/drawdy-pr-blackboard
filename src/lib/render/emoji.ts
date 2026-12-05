// Only the shortcodes PRs use most; any other `:name:` stays as written.
const EMOJI: Record<string, string> = {
    tada: "🎉", sparkles: "✨", rocket: "🚀", bug: "🐛", fire: "🔥", zap: "⚡", memo: "📝", recycle: "♻️", art: "🎨", wrench: "🔧",
    hammer: "🔨", package: "📦", lock: "🔒", boom: "💥", warning: "⚠️", construction: "🚧", white_check_mark: "✅", heavy_check_mark: "✔️",
    x: "❌", lipstick: "💄", bookmark: "🔖", rotating_light: "🚨", arrow_up: "⬆️", arrow_down: "⬇️", pencil2: "✏️", eyes: "👀", wastebasket: "🗑️",
};

// Never inside code.
export const emojify = (text: string): string => text.replace(/:([a-z0-9_+-]+):/g, (whole, name: string) => EMOJI[name] ?? whole);
