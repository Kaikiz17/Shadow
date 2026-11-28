export const PBKDF2_ITERATIONS = 210_000;
export const VERIFIER_TEXT = "shadow-vault-v1";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export type CipherBlob = {
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
};

export async function deriveKey(passphrase: string, salt: Uint8Array, iterations = PBKDF2_ITERATIONS): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", encoder.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function encryptUtf8(key: CryptoKey, text: string): Promise<CipherBlob> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(text));
  return { iv, ciphertext };
}

export async function decryptUtf8(key: CryptoKey, blob: CipherBlob): Promise<string> {
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: blob.iv as BufferSource },
    key,
    blob.ciphertext,
  );
  return decoder.decode(plain);
}

export async function encryptJson(key: CryptoKey, value: unknown): Promise<CipherBlob> {
  return encryptUtf8(key, JSON.stringify(value));
}

export async function decryptJson<T>(key: CryptoKey, blob: CipherBlob): Promise<T> {
  const text = await decryptUtf8(key, blob);
  return JSON.parse(text) as T;
}
