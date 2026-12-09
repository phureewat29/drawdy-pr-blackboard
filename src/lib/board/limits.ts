/** Imports nothing. */

// File counts, but `chars` caps each file's length and `inFlight` counts requests. Every changed file read is parsed.
export const READ = { code: 1_000, tests: 1_000, chars: 400_000, imports: 1_000, inFlight: 16 } as const;

// `cards` counts the PR card and context cards; `part` caps one thread's part when threads overflow the board. Drawdy
// keeps every card's frame loaded, and Chrome stopped drawing them between 200 and 250 on one page: two full boards fit.
export const LIMITS = { cards: 100, part: 8 } as const;
