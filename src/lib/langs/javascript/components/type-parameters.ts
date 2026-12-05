const IDENT = /^[A-Za-z_$][\w$]*/;
const OPENS: ReadonlySet<string> = new Set(["<", "(", "[", "{"]);
const CLOSES: ReadonlySet<string> = new Set([">", ")", "]", "}"]);

/** A value cut at its top-level commas; null when a bracket closes that never opened, or one stays open. The `>` of `=>` closes nothing. */
const topLevelParts = (value: string): string[] | null => {
    const end = value.split("").reduce<{ depth: number; from: number; parts: string[] } | null>(
        (s, c, i) => {
            if (!s) return null;
            if (OPENS.has(c)) return { ...s, depth: s.depth + 1 };
            if (CLOSES.has(c) && !(c === ">" && value[i - 1] === "=")) return s.depth > 0 ? { ...s, depth: s.depth - 1 } : null;
            return c === "," && s.depth === 0 ? { depth: 0, from: i + 1, parts: [...s.parts, value.slice(s.from, i)] } : s;
        },
        { depth: 0, from: 0, parts: [] },
    );
    return end && end.depth === 0 ? [...end.parts, value.slice(end.from)] : null;
};

/** The names a `generic` attribute declares, `T extends A<B>, const U = C` giving T and U; null when one part names none. */
export const typeParameters = (value: string | true): string[] | null => {
    if (value === true) return null;
    const names = topLevelParts(value)?.map((p) => IDENT.exec(p.trim().replace(/^(?:(?:const|in|out)\s+)+/, ""))?.[0]);
    return names?.every((n): n is string => n !== undefined) ? names : null;
};
