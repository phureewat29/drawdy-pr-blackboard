import { sortBy } from "../../../vendor/es-toolkit.ts";
import { wordOf, type LinkWord, type Pin, type Review } from "../review.ts";
import { fileName } from "../../core/paths.ts";

const LINK_WORDS: { kind: LinkWord; into: boolean; word: string }[] = [
    { kind: "calls", into: true, word: "called by" },
    { kind: "uses", into: true, word: "used by" },
    { kind: "tests", into: true, word: "tested by" },
    { kind: "imports", into: true, word: "imported by" },
    { kind: "calls", into: false, word: "calls" },
    { kind: "uses", into: false, word: "uses" },
    { kind: "tests", into: false, word: "tests" },
    { kind: "imports", into: false, word: "imports" },
];

type LinkGroup = { word: string; links: { link: string; name: string }[] };

// A file card goes by its file: `imported by hono-base.ts`, not `imported by hono-base.ts imports`.
const linkName = (pin: Pin | undefined, id: string): string => (pin?.kind === "file" ? fileName(pin.path) : (pin?.name ?? id));

// Every link, drawn or not, named in board order, the order Next walks.
export const linkGroups = (pin: Pick<Pin, "id">, review: Pick<Review, "links" | "pins" | "order">): LinkGroup[] => {
    const nameOf = (id: string) => linkName(review.pins.find((p) => p.id === id), id);
    return LINK_WORDS.map(({ kind, into, word }) => {
        const links = review.links.filter((l) => (into ? l.to : l.from) === pin.id && wordOf(l) === kind).map((l) => ({ link: l.id, card: into ? l.from : l.to }));
        return { word, links: sortBy(links, [(l) => review.order.indexOf(l.card)]).map((l) => ({ link: l.link, name: nameOf(l.card) })) };
    }).filter((g) => g.links.length > 0);
};
