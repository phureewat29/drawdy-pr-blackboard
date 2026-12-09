// Items after the first result are never asked: callers' caches fill in the order they ask.
export const firstResult = <T, R>(items: readonly T[], result: (item: T) => R | null | undefined): R | undefined => {
    // hot path: every first-answer search in the packs and the board runs here; as a reduce it took 1.37x as long (10 rules, best of 15).
    for (const item of items) {
        const found = result(item);
        if (found !== null && found !== undefined) return found;
    }
    return undefined;
};

// Items after the first null are never asked, and callers rely on that.
export const mapAllOrNull = <T, U>(items: Iterable<T>, toValue: (item: T) => U | null): U[] | null => {
    const values: U[] = [];
    // hot path: 138,118 calls in one Kotlin corpus replay; as a reduce it took 1.55x as long on four items (best of 15).
    for (const item of items) {
        const value = toValue(item);
        if (value === null) return null;
        values.push(value);
    }
    return values;
};

// Breadth first, in the order met: a Set keeps that order.
export const reachable = <T>(start: Iterable<T>, next: (item: T) => Iterable<T>): T[] => {
    const met = new Set<T>();
    const meet = (item: T): boolean => {
        if (met.has(item)) return false;
        met.add(item);
        return true;
    };
    const walk = { frontier: Array.from(start).filter(meet) };
    // hot path: as recursion, one level a call, this overflowed the stack on oven-sh/bun#30412.
    while (walk.frontier.length > 0) walk.frontier = walk.frontier.flatMap((item) => Array.from(next(item))).filter(meet);
    return [...met];
};

export const runsOf = <T>(items: readonly T[], startsRun: (item: T, before: T, i: number) => boolean): T[][] =>
    items.reduce<T[][]>((runs, item, i) => {
        const run = runs[runs.length - 1];
        if (i > 0 && run !== undefined && !startsRun(item, items[i - 1], i)) run.push(item);
        else runs.push([item]);
        return runs;
    }, []);
