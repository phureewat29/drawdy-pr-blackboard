import { ancestorOfType, ancestors, child, isComment, namedChildren, nodesWhere, prevSibling, textOf, type Flat } from "../../../engine/syntax.ts";
import { lookup } from "../../../core/maps.ts";
import { perTree } from "../../../core/memo.ts";
import { FUNCTIONS } from "./nodes.ts";

const docBefore = (t: Flat, n: number): number => {
    const prev = n < 0 ? -1 : prevSibling(t, n);
    if (prev < 0 || !isComment(t, prev) || !textOf(t, prev).startsWith("/**")) return -1;
    return /^\s*$/.test(t.text.slice(t.end[prev], t.start[n])) ? prev : -1;
};

const hostOf = (t: Flat, n: number): number => (t.type[t.parent[n]] === "export_statement" ? t.parent[n] : n);

const closingBrace = (s: string, from: number, depth: number): number => {
    const open = s.indexOf("{", from);
    const close = s.indexOf("}", from);
    if (close < 0) return -1;
    if (open >= 0 && open < close) return closingBrace(s, open + 1, depth + 1);
    return depth === 1 ? close : closingBrace(s, close + 1, depth - 1);
};

/** The type in braces right after `at` in a doc comment, its own braces balanced: `{{ a: B }}` gives `{ a: B }`. */
const braced = (s: string, at: number): { type: string; end: number } | null => {
    const open = s.indexOf("{", at);
    if (open < 0 || !/^\s*$/.test(s.slice(at, open))) return null;
    const close = closingBrace(s, open + 1, 1);
    return close < 0 ? null : { type: s.slice(open + 1, close).trim(), end: close + 1 };
};

const tagEnds = (text: string, tag: RegExp): number[] => [...text.matchAll(tag)].map((m) => m.index + m[0].length);

const typeTag = (t: Flat, n: number): string | null => {
    const c = docBefore(t, n);
    if (c < 0) return null;
    const text = textOf(t, c);
    const m = /@type\b/.exec(text);
    return m ? (braced(text, m.index + m[0].length)?.type ?? null) : null;
};

const functionHost = (t: Flat, fn: number): number => {
    if (t.type[fn] === "function_declaration" || t.type[fn] === "generator_function_declaration" || t.type[fn] === "method_definition") return hostOf(t, fn);
    const p = t.parent[fn];
    return HOSTS(t.type[p])?.(t, p) ?? -1;
};

const itself = (_: Flat, p: number) => p;

/** By the node that holds a function: where the doc comment before it sits. */
const HOSTS = lookup<(t: Flat, p: number) => number>({
    variable_declarator: (t, p) => hostOf(t, t.parent[p]),
    pair: itself,
    field_definition: itself,
    export_statement: itself,
    assignment_expression: (t, p) => (t.type[t.parent[p]] === "expression_statement" ? t.parent[p] : -1),
});

/** The `@type` of the doc comment before a variable's statement, for its first declarator only. */
export const variableDocType = (t: Flat, declarator: number): string | null => {
    if (t.type[declarator] !== "variable_declarator") return null;
    const statement = t.parent[declarator];
    return namedChildren(t, statement).find((c) => t.type[c] === "variable_declarator") === declarator ? typeTag(t, hostOf(t, statement)) : null;
};

/** The JSDoc type a parameter has: a `@type` doc comment right before it, else its function's `@param {T} name`. */
export const paramDocType = (t: Flat, name: number): string | null => {
    // A plain name, or one with a default: `x`, `x = …`.
    const param = t.type[t.parent[name]] === "assignment_pattern" && child(t, t.parent[name], "left") === name ? t.parent[name] : name;
    const params = t.parent[param];
    const fn = t.type[params] === "formal_parameters" ? t.parent[params] : params;
    if (!FUNCTIONS.has(t.type[fn]) || (t.type[params] !== "formal_parameters" && child(t, fn, "parameter") !== param)) return null;
    const own = t.type[params] === "formal_parameters" ? typeTag(t, param) : null;
    if (own !== null) return own;
    const doc = docBefore(t, functionHost(t, fn));
    if (doc < 0) return null;
    const text = textOf(t, doc);
    const wanted = textOf(t, name);
    const named = tagEnds(text, /@(?:param|arg|argument)\b/g).flatMap((end) => {
        const type = braced(text, end);
        const nm = type && /^\s*\[?\s*([A-Za-z_$][\w$]*)(?![\w$.])/.exec(text.slice(type.end));
        return type && nm ? [{ type: type.type, name: nm[1] }] : [];
    });
    return named.find((p) => p.name === wanted)?.type ?? null;
};

export const fieldDocType = (t: Flat, field: number): string | null => typeTag(t, field);

/** The JSDoc type a member's declaration gives it: a class field's, a `this.x = …`'s or a property's `@type`. */
export const memberDocType = (t: Flat, value: number): string | null => {
    const p = t.parent[value];
    if (t.type[p] === "field_definition" || t.type[p] === "pair") return typeTag(t, p);
    if (t.type[p] === "assignment_expression" && t.type[t.parent[p]] === "expression_statement") return typeTag(t, t.parent[p]);
    return null;
};

const SCOPES = new Set([...FUNCTIONS, "class_declaration", "class", "program"]);

const classHost = (t: Flat, c: number): number => {
    if (t.type[c] === "class_declaration") return hostOf(t, c);
    return t.type[t.parent[c]] === "variable_declarator" ? hostOf(t, t.parent[t.parent[c]]) : -1;
};

const scopeHost = (t: Flat, n: number): number => {
    if (FUNCTIONS.has(t.type[n])) return functionHost(t, n);
    return t.type[n] === "class_declaration" || t.type[n] === "class" ? classHost(t, n) : -1;
};

/** The `@template` names of the functions and classes around a node, which a JSDoc type there names before anything in scope. */
export const templatesAt = (t: Flat, at: number): Set<string> => new Set(ancestors(t, at).flatMap((a) => templateNames(t, a)));

const templateNames = (t: Flat, n: number): string[] => {
    const host = scopeHost(t, n);
    const doc = host >= 0 ? docBefore(t, host) : -1;
    if (doc < 0) return [];
    const text = textOf(t, doc);
    return tagEnds(text, /@template\b/g).flatMap((end) => {
        const constraint = braced(text, end);
        const list = /^\s*([A-Za-z_$][\w$]*(?:\s*,\s*[A-Za-z_$][\w$]*)*)/.exec(text.slice(constraint ? constraint.end : end));
        return list ? list[1].split(",").map((name) => name.trim()) : [];
    });
};

const typedefs = perTree((t: Flat): { name: string; scope: number }[] =>
    nodesWhere(t, (n) => isComment(t, n) && textOf(t, n).startsWith("/**")).flatMap((n) => {
        const text = textOf(t, n);
        const scope = ancestorOfType(t, n, SCOPES);
        return [...text.matchAll(/@(typedef|callback)\b/g)].flatMap((m) => {
            const end = m.index + m[0].length;
            const type = m[1] === "typedef" ? braced(text, end) : null;
            const name = /^\s*([A-Za-z_$][\w$]*)/.exec(text.slice(type ? type.end : end));
            return name ? [{ name: name[1], scope }] : [];
        });
    }),
);

/** Whether a name is a `@typedef` declared in a function, class or file around a node: one TypeScript takes for the type, not an import or a class of that name. */
export const typedefAt = (t: Flat, at: number, name: string): boolean => {
    const around = new Set(at < 0 ? [] : [at, ...ancestors(t, at)]);
    return typedefs(t).some((d) => d.name === name && (d.scope < 0 || around.has(d.scope)));
};

const OPENS: ReadonlySet<string> = new Set(["(", "<", "{", "["]);
const CLOSES: ReadonlySet<string> = new Set([")", ">", "}", "]"]);

/**
 * A JSDoc type split at its top-level `|`, `null`, `undefined` and `void` aside, each without `!`, `?` or `=`. A `>`
 * counts as a close wherever it is, `=>`'s too, which decides where a type splits.
 */
export const docTypeParts = (type: string): string[] => {
    const bare = (part: string) => part.trim().replace(/^[!?]/, "").replace(/=$/, "").trim();
    const { from, parts } = type.split("").reduce<{ depth: number; from: number; parts: string[] }>(
        (s, c, i) => {
            if (OPENS.has(c)) return { ...s, depth: s.depth + 1 };
            if (CLOSES.has(c)) return { ...s, depth: s.depth - 1 };
            return c === "|" && s.depth <= 0 ? { ...s, from: i + 1, parts: [...s.parts, bare(type.slice(s.from, i))] } : s;
        },
        { depth: 0, from: 0, parts: [] },
    );
    return [...parts, bare(type.slice(from))].filter((p) => p !== "" && !/^(null|undefined|void)$/.test(p));
};
