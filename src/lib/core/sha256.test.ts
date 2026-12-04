import { describe, expect, it } from "@jest/globals";
import { createHash } from "node:crypto";
import { range } from "../../vendor/es-toolkit.ts";
import { sha256 } from "./sha256.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("sha256", () => {
    it("gives the standard test vectors", () => {
        expect(sha256(bytes(""))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
        expect(sha256(bytes("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        expect(sha256(bytes("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"))).toBe("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
        expect(sha256(bytes("a".repeat(1_000_000)))).toBe("cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
    });

    it.each(range(50, 70))("agrees with Node's at %i bytes, around a block's padding", (n) => {
        const data = Uint8Array.from({ length: n }, (_, i) => (i * 31) & 255);
        expect(sha256(data)).toBe(createHash("sha256").update(data).digest("hex"));
    });
});
