import { lookup } from "../../../core/maps.ts";
import { ancestorOfType, child, childOfType, namedChildren, textOf, type Flat } from "../../../engine/syntax.ts";
import type { Scope, ScopeKind } from "./file-facts.ts";
import { variableKind, type Binder } from "./binder.ts";
import { ANY, TYPE, VALUE } from "./bindings.ts";
import { FUNCTIONS } from "./nodes.ts";

const CONDITIONAL_TYPE: ReadonlySet<string> = new Set(["conditional_type"]);

export const createScopeRules = (t: Flat, open: (kind: ScopeKind, parent: Scope) => Scope, binder: Binder) => {
    const { declare, declareName, declarePattern, functionScopeOf, typeParams, signature, variables, imports } = binder;
    /** Each conditional type's scope, where an `infer` anywhere in its `extends` clause declares its name. */
    const conditionals = new Map<number, Scope>();

    const functionDeclaration = (n: number, outer: Scope): Scope => {
        declareName(outer, n, "function", VALUE);
        return signature(open("function", outer), n);
    };
    const functionValue = (n: number, outer: Scope): Scope => {
        const inner = open("function", outer);
        declareName(inner, n, "function", VALUE);
        return signature(inner, n);
    };
    // A function type's or a call signature's parameters are names, not references: `(settings?: X) => void`.
    const typeSignature = (n: number, outer: Scope): Scope => signature(open("type", outer), n);
    const classDeclaration = (n: number, outer: Scope): Scope => {
        declareName(outer, n, "class", VALUE | TYPE);
        return typeParams(open("class", outer), n);
    };
    const typeDeclaration = (n: number, outer: Scope): Scope => {
        declareName(outer, n, "type", TYPE);
        return typeParams(open("type", outer), n);
    };
    const namespace = (n: number, outer: Scope): Scope => {
        const nm = child(t, n, "name");
        if (t.type[nm] === "identifier") declare(outer, nm, "namespace", ANY, { decl: n });
        return outer;
    };
    // A function's body shares its parameters' scope.
    const block = (n: number, outer: Scope): Scope => (t.field[n] === "body" && FUNCTIONS.has(t.type[t.parent[n]]) ? outer : open("block", outer));
    const declarations = (n: number, outer: Scope): Scope => {
        variables(outer, n);
        return outer;
    };

    /** By node type: binds what the node declares and gives the scope its children sit in. Made per file: the handlers bind into its scopes. */
    const SCOPES = lookup<(n: number, outer: Scope) => Scope>({
        function_declaration: functionDeclaration,
        generator_function_declaration: functionDeclaration,
        function_signature: (n, outer) => {
            // An overload's signature binds nothing beside its implementation.
            const nm = child(t, n, "name");
            if (nm >= 0 && !(outer.bindings.get(textOf(t, nm)) ?? []).some((b) => b.kind === "function")) declare(outer, nm, "function", VALUE, { decl: n });
            return typeParams(open("type", outer), n);
        },
        function_expression: functionValue,
        function: functionValue,
        generator_function: functionValue,
        arrow_function: (n, outer) => signature(open("arrow", outer), n),
        method_definition: (n, outer) => signature(open("function", outer), n),
        method_signature: typeSignature,
        abstract_method_signature: typeSignature,
        function_type: typeSignature,
        constructor_type: typeSignature,
        call_signature: typeSignature,
        construct_signature: typeSignature,
        index_signature: (n, outer) => {
            const inner = open("type", outer);
            const nm = child(t, n, "name");
            if (nm >= 0) declare(inner, nm, "param", VALUE);
            return inner;
        },
        // `[K in keyof T]`, in its index signature's scope.
        mapped_type_clause: (n, outer) => {
            const nm = child(t, n, "name");
            if (nm >= 0) declare(outer, nm, "typeparam", TYPE);
            return outer;
        },
        // `infer U`, in its conditional type's scope, from within a function type or a tuple too.
        infer_type: (n, outer) => {
            const nm = childOfType(t, n, "type_identifier");
            if (nm >= 0) declare(conditionals.get(ancestorOfType(t, n, CONDITIONAL_TYPE)) ?? outer, nm, "typeparam", TYPE);
            return outer;
        },
        conditional_type: (n, outer) => {
            const s = open("type", outer);
            conditionals.set(n, s);
            return s;
        },
        // A labelled tuple's labels are names too: `[clear: () => void]`.
        tuple_type: (n, outer) => {
            const inner = open("type", outer);
            namedChildren(t, n)
                .filter((m) => t.type[m] === "required_parameter" || t.type[m] === "optional_parameter")
                .map((m) => {
                    const nm = child(t, m, "name");
                    return t.type[nm] === "rest_pattern" ? (namedChildren(t, nm)[0] ?? -1) : nm;
                })
                .filter((id) => id >= 0 && t.type[id] === "identifier")
                .forEach((id) => declare(inner, id, "param", VALUE));
            return inner;
        },
        class_declaration: classDeclaration,
        abstract_class_declaration: classDeclaration,
        class: (n, outer) => {
            const inner = open("class", outer);
            declareName(inner, n, "class", VALUE | TYPE);
            return typeParams(inner, n);
        },
        interface_declaration: typeDeclaration,
        type_alias_declaration: typeDeclaration,
        enum_declaration: (n, outer) => {
            declareName(outer, n, "enum", VALUE | TYPE);
            return outer;
        },
        internal_module: namespace,
        module: namespace,
        statement_block: block,
        switch_body: block,
        class_static_block: block,
        for_statement: (_, outer) => open("for", outer),
        for_in_statement: (n, outer) => {
            const inner = open("for", outer);
            const keyword = child(t, n, "kind");
            if (keyword >= 0) {
                const kind = variableKind(t, keyword);
                declarePattern(kind === "var" ? functionScopeOf(outer) : inner, child(t, n, "left"), kind, -1, -1);
            }
            return inner;
        },
        catch_clause: (n, outer) => {
            const inner = open("catch", outer);
            const p = child(t, n, "parameter");
            if (p >= 0) declarePattern(inner, p, "catch", -1, -1);
            return inner;
        },
        lexical_declaration: declarations,
        variable_declaration: declarations,
        import_statement: (n, outer) => {
            imports(n);
            return outer;
        },
    });

    const childScope = (n: number, outer: Scope): Scope => SCOPES(t.type[n])?.(n, outer) ?? outer;

    return { childScope };
};
