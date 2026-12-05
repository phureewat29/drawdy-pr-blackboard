/**
 * tree-sitter-typescript 0.23.2 inserts no semicolon before a member starting with `<`, so a generic call signature
 * after a member without one (`get: Get` then `<K>(key: K): V`) breaks the file. The `;` goes in the indentation, so
 * offsets and lines stay the same.
 */
export const repairCallSignatures = (text: string): string => {
    if (!/\n[ \t]+<([A-Za-z_$]|[ \t]*\r?\n)/.test(text)) return text;
    // Each line is read with the last line above it that isn't blank, as written.
    const { lines } = text.split("\n").reduce(
        (read: { lines: string[]; previous: string }, line) => {
            // `<T extends ...>(`, `<T, U>(`, or `<` alone with the type parameters on the next lines.
            const m = /^([ \t]*)[ \t]<(\s*$|[A-Za-z_$][\w$]*\s*(extends\b|,|=|>))/.exec(line);
            read.lines.push(m && read.previous && !/[;{(,[=|&:]\s*$|=>\s*$/.test(read.previous) ? `${m[1]};${line.slice(m[1].length + 1)}` : line);
            return { lines: read.lines, previous: line.trim() !== "" ? line : read.previous };
        },
        { lines: [], previous: "" },
    );
    return lines.join("\n");
};
