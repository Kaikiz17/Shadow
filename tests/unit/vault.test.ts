import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { VERIFIER_TEXT, decryptUtf8, deriveKey, encryptUtf8 } from "../../src/lib/crypto";
import { PERSONA_PROMPT } from "../../src/persona";
import { formatRemaining, isExpired } from "../../src/lib/time";

describe("vault crypto", () => {
  it("round-trips a passphrase and rejects a different one", async () => {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await deriveKey("shadow-test-pass", salt);
    const blob = await encryptUtf8(key, VERIFIER_TEXT);
    await expect(decryptUtf8(key, blob)).resolves.toBe(VERIFIER_TEXT);
    const other = await deriveKey("wrong-passphrase", salt);
    await expect(decryptUtf8(other, blob)).rejects.toThrow();
  });
});

describe("self-destruct clock", () => {
  it("expires only at the stored instant", () => {
    expect(isExpired(null, 10_000)).toBe(false);
    expect(isExpired(5_000, 4_999)).toBe(false);
    expect(isExpired(5_000, 5_000)).toBe(true);
  });

  it("formats a countdown", () => {
    expect(formatRemaining(0)).toBe("0:00");
    expect(formatRemaining(90_000)).toBe("1:30");
    expect(formatRemaining(3_661_000)).toBe("1:01:01");
  });
});

describe("persona prompt", () => {
  it("matches the training file", () => {
    const file = readFileSync(new URL("../../training/persona_prompt.txt", import.meta.url), "utf8").trim();
    expect(file).toBe(PERSONA_PROMPT);
  });
});

describe("vault metadata", () => {
  it("accepts a complete vault record and rejects missing or empty fields", async () => {
    const { isVaultMeta } = await import("../../src/lib/db");
    const valid = {
      salt: new Uint8Array(16).fill(1),
      iterations: 210_000,
      iv: new Uint8Array(12).fill(2),
      verifier: new Uint8Array(32).fill(3).buffer,
    };
    expect(isVaultMeta(valid)).toBe(true);
    expect(isVaultMeta(null)).toBe(false);
    expect(isVaultMeta({})).toBe(false);
    expect(isVaultMeta({ ...valid, salt: new Uint8Array() })).toBe(false);
    expect(isVaultMeta({ ...valid, iterations: 0 })).toBe(false);
    expect(isVaultMeta({ ...valid, verifier: undefined })).toBe(false);
  });
});
