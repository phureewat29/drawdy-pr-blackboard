import type { PrFile, PrInfo } from "../../github/github.ts";
import { cardNameOf } from "../../engine/naming.ts";
import type { Unit } from "../../engine/pack.ts";
import { planBoard, type BoardPlan } from "../layout.ts";
import type { Analysed, Review } from "../review.ts";
import { fileBoard, symbolBoard, withHolderNames, type BoardContext } from "./cards.ts";
import { reviewFiles } from "./changes.ts";
import { hang } from "./hang.ts";
import { limit, unpinnedOf } from "./limit.ts";
import { linksOf } from "./links.ts";

export type Built = { review: Review; plan: BoardPlan };

// The steps walk the cards in board order, which the layout decides, so the board is planned here, once.
export const buildReview = (pr: PrInfo, prFiles: readonly PrFile[], analysed: Analysed): Built => {
    const heads = new Map([...analysed.texts].map(([path, text]) => [path, text.split("\n")]));
    const nameOf = (u: Unit) => analysed.cardNames.get(u.id) ?? cardNameOf(u);
    const { files, units } = reviewFiles(prFiles, analysed, heads, nameOf);
    const context: BoardContext = { files, heads, facts: analysed.facts, refs: analysed.refs, units, nameOf, isImport: analysed.isImport };
    const draft = files.flatMap((f) => f.units).length >= 2 ? symbolBoard(context) : fileBoard(context);
    // Which cards a full board keeps depends on where tests hang, so links are found once on every card, then again on those kept.
    const limited = limit(hang({ ...draft, links: linksOf(draft.pins, context) }), files);
    const linked = hang({ ...limited, links: linksOf(limited.pins, context) });
    const board = { ...linked, pins: withHolderNames(linked.pins, context) };
    const review: Review = { pr, files, ...board, order: [], unpinned: unpinnedOf(board, files) };
    const plan = planBoard(review);
    return { review: { ...review, order: plan.order }, plan };
};
