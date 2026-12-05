/** Imports nothing. */

// File counts, but `chars` caps each file's length and `inFlight` counts requests. Every changed file read is parsed.
export const READ = { code: 40, tests: 40, chars: 400_000, imports: 300, inFlight: 16 } as const;

// `cards` counts the PR card and context cards; `part` caps one thread's part when threads overflow the board.
export const LIMITS = { cards: 32, part: 8 } as const;
