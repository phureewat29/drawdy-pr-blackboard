import type { PrRef } from "../../../github/pr-ref.ts";

/** Node 24's `builtinModules`; the last four exist only with the `node:` prefix. */
const NODE_BUILTINS = new Set([
    "_http_agent", "_http_client", "_http_common", "_http_incoming", "_http_outgoing", "_http_server", "_stream_duplex", "_stream_passthrough", "_stream_readable",
    "_stream_transform", "_stream_wrap", "_stream_writable", "_tls_common", "_tls_wrap", "assert", "assert/strict", "async_hooks", "buffer", "child_process", "cluster",
    "console", "constants", "crypto", "dgram", "diagnostics_channel", "dns", "dns/promises", "domain", "events", "fs", "fs/promises", "http", "http2", "https",
    "inspector", "inspector/promises", "module", "net", "os", "path", "path/posix", "path/win32", "perf_hooks", "process", "punycode", "querystring", "readline",
    "readline/promises", "repl", "stream", "stream/consumers", "stream/promises", "stream/web", "string_decoder", "sys", "timers", "timers/promises", "tls",
    "trace_events", "tty", "url", "util", "util/types", "v8", "vm", "wasi", "worker_threads", "zlib", "node:sea", "node:sqlite", "node:test", "node:test/reporters",
]);

const SOURCES: ReadonlyMap<string, (name: string) => string> = new Map([
    ["nodejs/node", (name: string) => `lib/${name}.js`],
    ["oven-sh/bun", (name: string) => `src/js/node/${name.replaceAll("/", ".")}.ts`],
]);

/** The linker's one guess: in a repository that implements Node's built-ins, an import of one means its own file, when the PR changes it. */
export const builtinRule = (base: PrRef, changed: ReadonlySet<string>): ((spec: string) => string | null) => {
    const fileOf = SOURCES.get(`${base.owner}/${base.name}`.toLowerCase());
    if (!fileOf) return () => null;
    return (spec) => {
        const name = spec.replace(/^node:/, "");
        if (!NODE_BUILTINS.has(spec) && !(NODE_BUILTINS.has(name) && !NODE_BUILTINS.has(`node:${name}`))) return null;
        const path = fileOf(name);
        return changed.has(path) ? path : null;
    };
};
