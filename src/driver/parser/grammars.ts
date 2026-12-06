/**
 * The parser's files: the tree-sitter runtime and the grammars a PR needs, downloaded once from jsDelivr at pinned
 * versions and kept in kv-storage, each checked against the SHA-256 written here before it reaches WebAssembly.
 * Only the driver reaches kv-storage, so the parser worker asks it for them (`parser.ts`).
 */

import type { Fetch } from "../../lib/github/github.ts";
import { PACKS } from "../../lib/registry/packs.ts";
import { packOfGrammar } from "../../lib/registry/language.ts";
import { err, ok, resultOf, type Result } from "../../lib/core/result.ts";
import { sha256 } from "../../lib/core/sha256.ts";
import { messageOf } from "../../lib/core/text.ts";
import type { ParserFile } from "../../worker/protocol.ts";
import { inWords, unexpected, type Failure } from "../report/failure.ts";
import { JSDELIVR } from "../host/network.ts";
import type { Storage } from "../host/storage.ts";

/** Every file the parser needs, at the version the tests ran: the tree-sitter runtime, then each pack's grammars (`langs/`). */
export const PINS: Record<ParserFile, { url: string; sha256: string }> = {
    runtime: { url: `${JSDELIVR}web-tree-sitter@0.27.1/web-tree-sitter.wasm`, sha256: "beca80e44cccbf2299ed4d1e3fa6462a9a6fe818aeebf847547a392227ce4acc" },
    ...Object.fromEntries(PACKS.flatMap((p) => p.grammars ?? []).map((x) => [x.name, { url: `${JSDELIVR}${x.package}@${x.version}/${x.file}`, sha256: x.sha256 }])),
};

/** The languages that have grammars, in the order the reader is told them. */
const ORDER = PACKS.filter((p) => p.grammars).map((p) => p.name);

/** What the reader is told a download or a failure is about: `TypeScript parser`, `Python and Go parsers`; one language's code by its name. */
export const languagesOf = (grammars: readonly string[]): { parser: string; code: string } => {
    const names = ORDER.filter((name) => grammars.some((g) => packOfGrammar(g)?.name === name));
    if (names.length === 0) return { parser: "parser", code: "code" };
    if (names.length === 1) return { parser: `${names[0]} parser`, code: names[0] };
    return { parser: `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} parsers`, code: "code" };
};

export type Grammars = {
    /**
     * A file's checked bytes: from storage, else from jsDelivr, calling `downloading` before it downloads. `words` name
     * what failed (`TypeScript parser`). A failure is forgotten, so the next open tries again.
     */
    bytes: (name: ParserFile, words: string, downloading: () => void) => Promise<Result<Uint8Array, Failure>>;
};

const bytesOf = async (body: { arrayBuffer: () => Promise<ArrayBuffer> }): Promise<Result<Uint8Array<ArrayBuffer>, unknown>> => {
    const read = await resultOf(() => body.arrayBuffer());
    return read.ok ? ok(new Uint8Array(read.value)) : read;
};

export const createGrammars = ({ storage, fetch }: { storage: Pick<Storage, "parser" | "saveParser">; fetch: Fetch }): Grammars => {
    /** The file this device keeps, while it still matches its pin. */
    const fromStorage = async (name: ParserFile): Promise<Result<Uint8Array | null, Failure>> => {
        const got = await storage.parser(name);
        if (!got || got.sha256 !== PINS[name].sha256) return ok(null);
        const data = await bytesOf(got.blob);
        if (!data.ok) return err(unexpected(data.error));
        return sha256(data.value) === PINS[name].sha256 ? data : ok(null);
    };
    const download = async (name: ParserFile, words: string): Promise<Result<Uint8Array, Failure>> => {
        const { url, sha256: pinned } = PINS[name];
        const failed = (why: string) => {
            console.warn(`[pr-blackboard] ${url}: ${why}`);
            return err(inWords(`Couldn't download the ${words} from cdn.jsdelivr.net. Try again.`));
        };
        const reached = await resultOf(() => fetch(url));
        if (!reached.ok) return failed(messageOf(reached.error));
        const res = reached.value;
        if (!res.ok) return failed(`HTTP ${res.status}`);
        const data = await bytesOf(res);
        if (!data.ok) return failed(messageOf(data.error));
        const got = sha256(data.value);
        if (got !== pinned) return failed(`SHA-256 ${got}, pinned ${pinned}`);
        await storage.saveParser(name, got, data.value);
        return data;
    };
    const load = async (name: ParserFile, words: string, downloading: () => void): Promise<Result<Uint8Array, Failure>> => {
        const kept = await fromStorage(name);
        if (!kept.ok) return kept;
        if (kept.value) return ok(kept.value);
        downloading();
        return download(name, words);
    };

    const started = new Map<ParserFile, Promise<Result<Uint8Array, Failure>>>();
    return {
        bytes: (name, words, downloading) => {
            const known = started.get(name);
            if (known) return known;
            const made = load(name, words, downloading).then((got) => {
                if (!got.ok) started.delete(name);
                return got;
            });
            started.set(name, made);
            return made;
        },
    };
};
