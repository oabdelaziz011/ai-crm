import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { encryptedKeyToPostgresBytea } from "./encrypted-key-bytea.js";

describe("encryptedKeyToPostgresBytea", () => {
  const bytes = Uint8Array.from([0xc3, 0x0d, 0x04, 0x07]);
  const hex = "\\xc30d0407";

  it("keeps postgres hex bytea", () => {
    assert.equal(encryptedKeyToPostgresBytea(hex), hex);
  });

  it("encodes raw bytes and JSON buffers as hex bytea", () => {
    assert.equal(encryptedKeyToPostgresBytea(bytes), hex);
    assert.equal(encryptedKeyToPostgresBytea({ type: "Buffer", data: [0xc3, 0x0d, 0x04, 0x07] }), hex);
    assert.equal(
      encryptedKeyToPostgresBytea(JSON.stringify({ type: "Buffer", data: [0xc3, 0x0d, 0x04, 0x07] })),
      hex,
    );
  });

  it("decodes base64 ciphertext", () => {
    const base64 = Buffer.from(bytes).toString("base64");
    assert.equal(encryptedKeyToPostgresBytea(base64), hex);
  });
});
