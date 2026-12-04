/** Repository paths: `/` between folders, relative to the root, which is "". None starts with `/` or holds `//`. */

export const dirOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));

export const fileName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** Lowercase; "" for a dotless name. */
export const extensionOf = (path: string): string => {
    const name = fileName(path);
    const dot = name.lastIndexOf(".");
    return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
};

/** As written: no `.` or `..` folded (`normalize` does that). */
export const inDir = (dir: string, rel: string): string => (dir ? `${dir}/${rel}` : rel);

const foldPart = (folders: string[] | null, part: string): string[] | null => {
    if (folders === null || part === "" || part === ".") return folders;
    if (part === "..") return folders.pop() === undefined ? null : folders;
    folders.push(part);
    return folders;
};

// Null when the path climbs above the root.
export const normalize = (path: string): string | null => path.split("/").reduce<string[] | null>(foldPart, [])?.join("/") ?? null;

export const foldersUp = (dir: string): string[] => (dir ? [dir, ...foldersUp(dirOf(dir))] : [""]);
