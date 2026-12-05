import { child, hasToken, textOf, type Flat } from "../../../engine/syntax.ts";
import type { FileFacts } from "../facts/file-facts.ts";
import { outermost, propName, unwrap } from "../facts/nodes.ts";
import { bindingOf, VALUE } from "../facts/bindings.ts";
import type { Context } from "./context.ts";
import { asSide, merge, shaped, unknown, type Side, type Val } from "./values.ts";

const classOfBody = (t: Flat, body: number): number => (t.type[body] === "class_body" ? t.parent[body] : -1);

/** In a Vue component, Vue binds the functions of its options to the component's instance, whatever object holds them: `this` there is unknown. */
const optionsThis = (f: FileFacts): Val | null => (f.component?.framework === "vue" ? unknown("this in a component's options") : null);

const PARENS: ReadonlySet<string> = new Set(["parenthesized_expression"]);

const shapeOr = (f: FileFacts, n: number, side: Side, why: string): Val => {
    const s = f.shapes.get(n);
    return s ? shaped(s, side, f) : unknown(why);
};

const sideOf = (t: Flat, member: number): Side => (hasToken(t, member, "static") ? "static" : "instance");

export const createReceivers = ({ evalExpr, bindingVal }: Context) => {
    const receiverVal = (f: FileFacts, obj: number): Val => {
        if (f.flat.type[obj] !== "super") return evalExpr(f, obj);
        const self = thisVal(f, obj);
        if (self.unknown) return self;
        const bases = self.shapes.flatMap((s) => s.shape.heritage.map((h) => ({ h, side: s.side, file: s.file })));
        if (bases.length === 0) return unknown("super without a base class");
        // super reads the base's prototype: not what a constructor assigns to `this`.
        return { ...merge(...bases.map((b) => asSide(evalExpr(b.file, b.h), b.side))), protoOnly: true };
    };

    const thisVal = (f: FileFacts, node: number): Val => thisFrom(f, node, f.flat.parent[node]);

    /** `this` seen from `prev`, a child of `a`, walking up. */
    const thisFrom = (f: FileFacts, prev: number, a: number): Val => {
        const t = f.flat;
        if (a < 0) return unknown("top-level this");
        switch (t.type[a]) {
            case "public_field_definition":
            case "field_definition":
                if (t.field[prev] === "value") return shapeOr(f, classOfBody(t, t.parent[a]), sideOf(t, a), "this in a field");
                break;
            case "class_static_block":
                return shapeOr(f, classOfBody(t, t.parent[a]), "static", "this in a static block");
            case "method_definition": {
                const holder = t.parent[a];
                if (t.type[holder] === "object") return optionsThis(f) ?? shapeOr(f, holder, "instance", "this in an object method");
                return shapeOr(f, classOfBody(t, holder), sideOf(t, a), "this in a method");
            }
            case "function_declaration":
            case "generator_function_declaration":
                return shapeOr(f, a, "instance", "this in a nested function");
            case "function_expression":
            case "function":
            case "generator_function":
                return functionThis(f, a);
            case "class_body":
            case "program":
                return unknown("top-level this");
        }
        return thisFrom(f, a, t.parent[a]);
    };

    const functionThis = (f: FileFacts, fn: number): Val => {
        const t = f.flat;
        const outer = outermost(t, fn, PARENS);
        const p = t.parent[outer];
        if (t.type[p] === "pair") {
            const s = f.shapes.get(t.parent[p]);
            return optionsThis(f) ?? (s ? shaped(s, "instance", f) : unknown("this in an object function"));
        }
        const lhs = child(t, p, "left");
        if (t.type[p] === "assignment_expression" && t.field[outer] === "right" && t.type[lhs] === "member_expression") {
            const obj = unwrap(t, child(t, lhs, "object"));
            // X.prototype.y = function, P.y = function (P = X.prototype): an instance of X. X.y = function: X itself.
            const owner = protoOwner(f, obj);
            return owner ? asSide(owner, "instance") : evalExpr(f, obj);
        }
        const s = t.type[p] === "variable_declarator" ? f.shapes.get(fn) : undefined;
        return s ? shaped(s, "instance", f) : unknown("this in a function expression");
    };

    /** For `X.prototype` or a prototype alias, X's value; else null. */
    const protoOwner = (f: FileFacts, obj: number): Val | null => {
        const t = f.flat;
        if (t.type[obj] === "identifier") {
            const owner = f.protoAliases.get(textOf(t, obj));
            const b = owner ? bindingOf(f.module, owner, VALUE) : null;
            return b ? bindingVal(f, b) : null;
        }
        if (t.type[obj] === "member_expression" && propName(t, child(t, obj, "property")) === "prototype") return evalExpr(f, unwrap(t, child(t, obj, "object")));
        return null;
    };

    return { receiverVal, thisVal };
};
