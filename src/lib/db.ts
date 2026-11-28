import { decryptJson, encryptJson, type CipherBlob } from "./crypto";
import type { ChatMessage, ChatMeta, SecretPayload, StoredChat, VaultMeta } from "../types";
import { chatTitle } from "./time";

export const DB_NAME = "shadow";
const DB_VERSION = 1;
const META_KEY = "vault";

let dbPromise: Promise<IDBDatabase> | null = null;

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed."));
  });
}

export function resetDbCache(): void {
  dbPromise = null;
}

export function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
      if (!db.objectStoreNames.contains("chats")) {
        const store = db.createObjectStore("chats", { keyPath: "id" });
        store.createIndex("byExpiry", "expiresAt");
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        resetDbCache();
      };
      resolve(db);
    };
    request.onerror = () => {
      resetDbCache();
      reject(request.error ?? new Error("Could not open the local database."));
    };
    request.onblocked = () => {
      resetDbCache();
      reject(new Error("Shadow's database is open in another tab. Close that tab and try again."));
    };
  });
  return dbPromise;
}

async function metaStore(mode: IDBTransactionMode) {
  const db = await openDb();
  return db.transaction("meta", mode).objectStore("meta");
}

export async function readVaultMeta(): Promise<VaultMeta | null> {
  const store = await metaStore("readonly");
  const value = await requestToPromise(store.get(META_KEY));
  return (value as VaultMeta | undefined) ?? null;
}

export async function writeVaultMeta(meta: VaultMeta): Promise<void> {
  const store = await metaStore("readwrite");
  await requestToPromise(store.put(meta, META_KEY));
}

export async function hasVault(): Promise<boolean> {
  const meta = await readVaultMeta();
  return meta != null;
}

function toMeta(row: StoredChat, payload: SecretPayload): ChatMeta {
  return {
    id: row.id,
    title: payload.title || "New chat",
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    expiresAt: row.expiresAt,
    ttlMs: row.ttlMs,
  };
}

export async function createChat(key: CryptoKey, ttlMs: number | null = null): Promise<{ meta: ChatMeta; messages: ChatMessage[] }> {
  const now = Date.now();
  const payload: SecretPayload = { v: 1, title: "New chat", messages: [] };
  const secret = await encryptJson(key, payload);
  const row: StoredChat = {
    id: crypto.randomUUID(),
    createdAt: now,
    updatedAt: now,
    expiresAt: ttlMs == null ? null : now + ttlMs,
    ttlMs,
    iv: secret.iv,
    ciphertext: secret.ciphertext,
  };
  const db = await openDb();
  const store = db.transaction("chats", "readwrite").objectStore("chats");
  await requestToPromise(store.add(row));
  return { meta: toMeta(row, payload), messages: [] };
}

export async function readChat(key: CryptoKey, id: string): Promise<{ meta: ChatMeta; messages: ChatMessage[] } | null> {
  const db = await openDb();
  const store = db.transaction("chats", "readonly").objectStore("chats");
  const row = (await requestToPromise(store.get(id))) as StoredChat | undefined;
  if (!row) return null;
  const payload = await decryptJson<SecretPayload>(key, { iv: row.iv, ciphertext: row.ciphertext });
  return { meta: toMeta(row, payload), messages: payload.messages ?? [] };
}

export async function listChats(key: CryptoKey): Promise<{ meta: ChatMeta; messages: ChatMessage[] }[]> {
  const db = await openDb();
  const store = db.transaction("chats", "readonly").objectStore("chats");
  const rows = (await requestToPromise(store.getAll())) as StoredChat[];
  const chats: { meta: ChatMeta; messages: ChatMessage[] }[] = [];
  for (const row of rows) {
    try {
      const payload = await decryptJson<SecretPayload>(key, { iv: row.iv, ciphertext: row.ciphertext });
      chats.push({ meta: toMeta(row, payload), messages: payload.messages ?? [] });
    } catch {
      chats.push({
        meta: {
          id: row.id,
          title: "Unreadable chat",
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
          expiresAt: row.expiresAt,
          ttlMs: row.ttlMs,
        },
        messages: [],
      });
    }
  }
  chats.sort((a, b) => b.meta.updatedAt - a.meta.updatedAt);
  return chats;
}

export async function saveChatMessages(
  key: CryptoKey,
  id: string,
  messages: ChatMessage[],
): Promise<ChatMeta | null> {
  const db = await openDb();
  const tx = db.transaction("chats", "readwrite");
  const store = tx.objectStore("chats");
  const row = (await requestToPromise(store.get(id))) as StoredChat | undefined;
  if (!row) return null;
  const previous = await decryptJson<SecretPayload>(key, { iv: row.iv, ciphertext: row.ciphertext }).catch(
    () => ({ v: 1 as const, title: "New chat", messages: [] }),
  );
  const firstUser = messages.find((message) => message.role === "user" && message.content.trim());
  const title = firstUser ? chatTitle(firstUser.content) : previous.title || "New chat";
  const secret: CipherBlob = await encryptJson(key, { v: 1, title, messages } satisfies SecretPayload);
  const next: StoredChat = {
    ...row,
    updatedAt: Date.now(),
    iv: secret.iv,
    ciphertext: secret.ciphertext,
  };
  await requestToPromise(store.put(next));
  await transactionDone(tx);
  return toMeta(next, { v: 1, title, messages });
}

export async function setChatTtl(id: string, ttlMs: number | null): Promise<ChatMeta | null> {
  const db = await openDb();
  const tx = db.transaction("chats", "readwrite");
  const store = tx.objectStore("chats");
  const row = (await requestToPromise(store.get(id))) as StoredChat | undefined;
  if (!row) return null;
  const now = Date.now();
  row.ttlMs = ttlMs;
  row.expiresAt = ttlMs == null ? null : now + ttlMs;
  row.updatedAt = now;
  await requestToPromise(store.put(row));
  await transactionDone(tx);
  return {
    id: row.id,
    title: "",
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    expiresAt: row.expiresAt,
    ttlMs: row.ttlMs,
  };
}

export async function deleteChat(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction("chats", "readwrite");
  await requestToPromise(tx.objectStore("chats").delete(id));
  await transactionDone(tx);
}

export async function deleteExpired(now = Date.now()): Promise<string[]> {
  const db = await openDb();
  const tx = db.transaction("chats", "readwrite");
  const index = tx.objectStore("chats").index("byExpiry");
  const range = IDBKeyRange.upperBound(now);
  const removed: string[] = [];
  await new Promise<void>((resolve, reject) => {
    const cursor = index.openCursor(range);
    cursor.onerror = () => reject(cursor.error);
    cursor.onsuccess = () => {
      const current = cursor.result;
      if (!current) {
        resolve();
        return;
      }
      const row = current.value as StoredChat;
      if (row.expiresAt != null && row.expiresAt <= now) {
        removed.push(row.id);
        current.delete();
      }
      current.continue();
    };
  });
  await transactionDone(tx);
  return removed;
}

export async function deleteDatabase(): Promise<void> {
  if (dbPromise) {
    try {
      const db = await dbPromise;
      db.close();
    } catch {
      /* already broken */
    }
  }
  resetDbCache();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => resolve();
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("The local write was aborted."));
    tx.onerror = () => reject(tx.error ?? new Error("The local write failed."));
  });
}
