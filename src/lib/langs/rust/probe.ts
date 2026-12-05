/**
 * Rust's method probe: `x.f()` tries x's type by value, then `&`, then `&mut`, and a trait's `f` found at an earlier
 * step wins. An inherent method links only when no trait method of its name, in the files or the standard library,
 * takes `self` in a mode that comes first for x.
 */

import type { RulesFile } from "../../engine/rule-table.ts";
import { groupToMap, lookup } from "../../core/maps.ts";
import { ancestorOfType, child, children, namedChildren, nodesWhere, textOf, type Flat } from "../../engine/syntax.ts";

/** "other": `self` taken as another type, such as `self: Box<Self>`. */
type Mode = "value" | "ref" | "mut" | "other";

const selfParameterMode = (t: Flat, p: number): Mode => {
    const tokens = children(t, p).map((c) => t.type[c]);
    if (!tokens.includes("&")) return "value";
    return tokens.includes("mutable_specifier") ? "mut" : "ref";
};

const modeOf = (t: Flat, fn: number): Mode | null => {
    const takesSelf = (p: number) => t.type[p] === "self_parameter" || (t.type[p] === "parameter" && namedChildren(t, p).some((c) => t.type[c] === "self"));
    const p = namedChildren(t, child(t, fn, "parameters")).find(takesSelf);
    if (p === undefined) return null;
    if (t.type[p] === "self_parameter") return selfParameterMode(t, p);
    // `self: Self`, `self: &Self`, `self: &mut Self`; any other type (`Box<Self>`, `Pin<&mut Self>`) is another step of the probe.
    const type = child(t, p, "type");
    if (type >= 0 && textOf(t, type) === "Self") return "value";
    if (type >= 0 && t.type[type] === "reference_type" && textOf(t, child(t, type, "type")) === "Self") return namedChildren(t, type).some((c) => t.type[c] === "mutable_specifier") ? "mut" : "ref";
    return "other";
};

/** The standard library's trait methods by how they take `self`. */
const STD_MODES: readonly [Mode, string][] = [
    [
        "value",
        "into into_iter try_into into_future map filter filter_map flat_map flatten take skip take_while skip_while map_while step_by chain zip enumerate peekable rev cloned copied cycle fuse inspect scan count last sum product fold rfold reduce try_reduce for_each collect try_collect collect_into partition is_partitioned unzip max min max_by max_by_key min_by min_by_key clamp cmp partial_cmp eq ne lt le gt ge cmp_by partial_cmp_by eq_by is_sorted is_sorted_by is_sorted_by_key array_chunks map_windows intersperse intersperse_with bytes lines split add sub mul div rem neg not bitand bitor bitxor shl shr",
    ],
    [
        "mut",
        "write write_all write_vectored write_all_vectored write_fmt flush by_ref read read_vectored read_to_end read_to_string read_exact read_buf read_buf_exact fill_buf consume read_until read_line skip_until has_data_left seek rewind stream_position stream_len seek_relative next nth all any find find_map position rposition try_fold try_for_each try_find advance_by next_chunk next_back nth_back rfind try_rfold advance_back_by write_u8 write_u16 write_u32 write_u64 write_u128 write_usize write_i8 write_i16 write_i32 write_i64 write_i128 write_isize write_length_prefix write_str write_char extend extend_one extend_reserve add_assign sub_assign mul_assign div_assign rem_assign bitand_assign bitor_assign bitxor_assign shl_assign shr_assign deref_mut as_mut borrow_mut index_mut clone_from call_mut",
    ],
    [
        "ref",
        "clone to_string to_owned fmt eq ne partial_cmp lt le gt ge cmp hash deref as_ref borrow index size_hint len is_empty source description cause type_id finish build_hasher hash_one call provide",
    ],
];

const traitMethod = (t: Flat, n: number): boolean => {
    if (t.type[n] !== "function_item" && t.type[n] !== "function_signature_item") return false;
    const list = t.parent[n];
    const owner = list >= 0 && t.type[list] === "declaration_list" ? t.parent[list] : -1;
    return owner >= 0 && (t.type[owner] === "trait_item" || (t.type[owner] === "impl_item" && child(t, owner, "trait") >= 0));
};

export const traitModes = (files: readonly RulesFile[]): ReadonlyMap<string, ReadonlySet<Mode>> => {
    const std = STD_MODES.flatMap(([mode, names]) => names.split(" ").map((name): [string, Mode] => [name, mode]));
    const declared = files.flatMap(({ flat: t }) =>
        nodesWhere(t, (n) => traitMethod(t, n)).flatMap((n): [string, Mode][] => {
            const mode = modeOf(t, n);
            return mode ? [[textOf(t, child(t, n, "name")), mode]] : [];
        })
    );
    return new Map([...groupToMap([...std, ...declared], ([name]) => name)].map(([name, named]) => [name, new Set(named.map(([, mode]) => mode))]));
};

const ALL: readonly Mode[] = ["value", "ref", "mut"];

/**
 * For a receiver's mode and an inherent method's: the trait modes the probe tries first, an inherent method before a
 * trait's at each step. A receiver that is another type (`Box<Self>`, `&&T`) meets traits implemented for that type
 * before x's own methods: any mode comes first.
 */
const FIRST: Record<"value" | "ref" | "mut" | "any" | "other", Record<"value" | "ref" | "mut", readonly Mode[]>> = {
    value: { value: [], ref: ["value"], mut: ["value", "ref"] },
    ref: { value: ["ref"], ref: [], mut: ["ref", "value"] },
    mut: { value: ["mut"], ref: ["mut", "value"], mut: [] },
    any: { value: ["ref", "mut"], ref: ["value", "mut"], mut: ["value", "ref"] },
    other: { value: ALL, ref: ALL, mut: ALL },
};

const typeMode = (t: Flat, type: number): keyof typeof FIRST => TYPE_MODES(t.type[type])?.(t, type) ?? "any";

const TYPE_MODES = lookup<(t: Flat, type: number) => keyof typeof FIRST>({
    reference_type: (t, type) => {
        const inner = child(t, type, "type");
        if (inner >= 0 && t.type[inner] === "reference_type") return "other";
        return namedChildren(t, type).some((c) => t.type[c] === "mutable_specifier") ? "mut" : "ref";
    },
    type_identifier: () => "value",
    scoped_type_identifier: () => "value",
    generic_type: () => "value",
    pointer_type: () => "other",
});

const FUNCTION_ITEM: ReadonlySet<string> = new Set(["function_item"]);

const receiverKind = (t: Flat, n: number, declared: number): keyof typeof FIRST => {
    if (n >= 0 && (t.type[n] === "self" || (t.type[n] === "identifier" && textOf(t, n) === "self"))) {
        const fn = ancestorOfType(t, n, FUNCTION_ITEM);
        return (fn >= 0 ? modeOf(t, fn) : null) ?? "any";
    }
    return declared >= 0 ? typeMode(t, declared) : "any";
};

/**
 * Whether a trait method of one of these modes would answer `x.f()` before this method, the probe trying its mode
 * first: then the call names nothing sure. One taking `self` as another type might. `declared` is the type x's binding
 * writes, or -1.
 */
export const shadowed = (call: Flat, receiver: number, declared: number, method: Flat, unitNode: number, modes: ReadonlySet<Mode>): boolean => {
    const mode = modeOf(method, unitNode);
    if (mode === null) return false;
    if (mode === "other" || modes.has("other")) return modes.size > 0;
    return FIRST[receiverKind(call, receiver, declared)][mode].some((m) => modes.has(m));
};
