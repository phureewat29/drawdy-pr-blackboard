/** Each screen is built anew as a detached tree, then patched in place: an element that stays keeps its focus, scroll and animation. */

import { icon, type IconName } from "../lib/render/icons.ts";
import { invariant, memoize } from "../vendor/es-toolkit.ts";

export type Child = Node | string | number | null | undefined | false | Child[];
export type Props = Record<string, string | number | boolean | null | undefined>;

const nodes = (child: Child): (Node | string)[] => {
    if (Array.isArray(child)) return child.flatMap(nodes);
    if (child === null || child === undefined || child === false) return [];
    return [typeof child === "number" ? String(child) : child];
};

/** `false`, `null` and `undefined` props and children are left out; a `true` prop is an empty attribute. */
export const h = (tag: string, props: Props = {}, ...children: Child[]): HTMLElement => {
    const el = document.createElement(tag);
    Object.entries(props).forEach(([name, value]) => {
        if (value !== false && value !== null && value !== undefined) el.setAttribute(name, value === true ? "" : String(value));
    });
    el.append(...nodes(children));
    return el;
};

export const cx = (...names: (string | false | null | undefined)[]): string => names.filter(Boolean).join(" ");

const parsed = memoize((markup: string): Element => {
    const template = document.createElement("template");
    template.innerHTML = markup;
    const el = template.content.firstElementChild;
    invariant(el, "An icon's markup holds an element");
    return el;
});

export const svg = (name: IconName, size: number, className = ""): Element => {
    const el = document.importNode(parsed(icon(name, size)), true);
    el.setAttribute("class", cx("i", className));
    return el;
};

/** For a child without an id that only sometimes shows, so its siblings keep their places across patches. */
export const keyed = <E extends Element>(key: string, el: E): E => {
    el.setAttribute("data-key", key);
    return el;
};

const KEPT = new WeakMap<Node, string>();

/** Keeps `el`'s children through patches while `signature` stays: for parsed HTML, and text fitted to its width. */
export const kept = <E extends Element>(el: E, signature: string): E => {
    KEPT.set(el, signature);
    return el;
};

/** Trusted HTML only: the description the driver rendered, every tag its choice and all text escaped. */
export const html = (el: HTMLElement, markup: string): HTMLElement => {
    el.innerHTML = markup;
    return kept(el, markup);
};

/** Marks focus the panel placed, not the reader: its tooltip waits for the reader's own focus. Patches keep it. */
export const PLACED = "data-placed";

const keyOf = (node: Node): string | null => {
    if (!(node instanceof Element)) return null;
    return node.getAttribute("data-key") ?? (node.id ? `#${node.id}` : null);
};

const patchText = (from: Node, to: Node) => {
    if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue;
};

const patchAttributes = (from: Element, to: Element) => {
    [...from.attributes].filter(({ name }) => !to.hasAttribute(name) && name !== PLACED).forEach(({ name }) => from.removeAttribute(name));
    [...to.attributes].filter(({ name, value }) => from.getAttribute(name) !== value).forEach(({ name, value }) => from.setAttribute(name, value));
};

export const patch = (from: Node, to: Node): void => {
    if (!(from instanceof Element) || !(to instanceof Element)) return patchText(from, to);
    patchAttributes(from, to);
    const signature = KEPT.get(to);
    if (signature === undefined) return patchChildren(from, to);
    if (KEPT.get(from) === signature) return;
    from.replaceChildren(...to.childNodes);
    KEPT.set(from, signature);
};

const unkeyedMatch = (node: ChildNode | null, next: Node): ChildNode | null => {
    if (!node || keyOf(node) !== null) return null;
    return node.nodeName === next.nodeName ? node : unkeyedMatch(node.nextSibling, next);
};

const dropUnkeyed = (node: ChildNode | null, end: ChildNode): ChildNode | null => {
    if (!node || node === end || keyOf(node) !== null) return node;
    const after = node.nextSibling;
    node.remove();
    return dropUnkeyed(after, end);
};

const removeFrom = (node: ChildNode | null): void => {
    if (!node) return;
    const after = node.nextSibling;
    node.remove();
    removeFrom(after);
};

const placeChild = (from: Element, keyed: Map<string | null, Element>, cursor: ChildNode | null, next: ChildNode): ChildNode | null => {
    const key = keyOf(next);
    const candidate = key === null ? unkeyedMatch(cursor, next) : keyed.get(key);
    const match = candidate?.nodeName === next.nodeName ? candidate : undefined;
    if (!match) {
        from.insertBefore(next, cursor);
        return cursor;
    }
    keyed.delete(key);
    const at = dropUnkeyed(cursor, match);
    if (match !== at) from.insertBefore(match, at);
    patch(match, next);
    return match === at ? match.nextSibling : at;
};

/**
 * A child that stays is patched where it is, and moves only when the new tree reorders it: a move can drop its focus
 * and reset its scroll. So children the new tree no longer has go first: the keyed ones up front, the unkeyed ones as
 * the match past them is found.
 */
const patchChildren = (from: Element, to: Element) => {
    const wanted = new Set([...to.children].map(keyOf));
    [...from.children].filter((child) => keyOf(child) !== null && !wanted.has(keyOf(child))).forEach((child) => child.remove());
    const keyed = new Map([...from.children].flatMap((child) => (keyOf(child) === null ? [] : [[keyOf(child), child] as const])));
    removeFrom([...to.childNodes].reduce((cursor, next) => placeChild(from, keyed, cursor, next), from.firstChild));
};
