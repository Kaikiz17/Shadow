import { decryptJson, encryptJson, type CipherBlob } from "./crypto";
import type { ChatMessage, ChatMeta, SecretPayload, StoredChat, VaultMeta } from "../types";
import { chatTitle } from "./time";

export const DB_NAME = "shadow";
export const DB_NAME_KEY = "shadow-db-name";
export const DB_OPEN_TIMEOUT = "The local database did not open in time.";
const DB_VERSION = 1;
const META_KEY = "vault";
const OPEN_MS = 4_000;
const WRITE_OPEN_MS = 1_500;
const CLOSE_MS = 250;
const DELETE_MS = 1_200;

let activeName = DB_NAME;
let dbPromise: Promise<IDBDatabase> | null = null;
let disabled = false;
let suspect = false;
let pendingPointer: string | null = null;

function readStoredName(): string {
  try {
    const stored = localStorage.getItem(DB_NAME_KEY);
    if (stored && isDbName(stored)) return stored;
  } catch {
    /* private mode */
  }
  return DB_NAME;
}

function writeStoredName(name: string): void {
  try {
    localStorage.setItem(DB_NAME_KEY, name);
  } catch {
    /* private mode */
  }
}

export function isDbName(value: string): boolean {
  return value === DB_NAME || /^shadow-v\d+$/.test(value);
}

export function currentDbName(): string {
  return activeName;
}

function nextDbName(): string {
  return `shadow-v${Date.now()}`;
}

try {
  activeName = readStoredName();
} catch {
  activeName = DB_NAME;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function hasBytes(value: unknown): boolean {
  if (value instanceof ArrayBuffer) return value.byteLength > 0;
  if (ArrayBuffer.isView(value)) return value.byteLength > 0;
  return false;
}

/** True when stored vault metadata is complete enough to unlock. */
export function isVaultMeta(value: unknown): value is VaultMeta {
  if (!value || typeof value !== "object") return false;
  const meta = value as Partial<VaultMeta>;
  return (
    hasBytes(meta.salt) &&
    typeof meta.iterations === "number" &&
    Number.isFinite(meta.iterations) &&
    meta.iterations > 0 &&
    hasBytes(meta.iv) &&
    hasBytes(meta.verifier)
  );
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed."));
  });
}

function hasStores(db: IDBDatabase): boolean {
  return db.objectStoreNames.contains("meta") && db.objectStoreNames.contains("chats");
}

function ensureStores(db: IDBDatabase): void {
  if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
  if (!db.objectStoreNames.contains("chats")) {
    const store = db.createObjectStore("chats", { keyPath: "id" });
    store.createIndex("byExpiry", "expiresAt");
  }
}

export function resetDbCache(): void {
  dbPromise = null;
}

export function disableDatabase(): void {
  disabled = true;
}

async function closeOpenConnection(promise: Promise<IDBDatabase> | null): Promise<void> {
  if (!promise) return;
  try {
    const db = await withTimeout(promise, CLOSE_MS, "close-timeout");
    db.close();
  } catch {
    void promise
      .then((db) => {
        try {
          db.close();
        } catch {
          /* already closed */
        }
      })
      .catch(() => undefined);
  }
}

export async function closeDatabase(): Promise<void> {
  const pending = dbPromise;
  resetDbCache();
  await closeOpenConnection(pending);
}

function openDbOnce(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(name, DB_VERSION);
    } catch (error) {
      reject(error instanceof Error ? error : new Error("Could not open the local database."));
      return;
    }
    request.onupgradeneeded = () => {
      ensureStores(request.result);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        resetDbCache();
        // Another tab wiped or upgraded the vault. Close so we don't block it.
        if (!disabled) location.reload();
      };
      if (db.version !== DB_VERSION || !hasStores(db)) {
        db.close();
        resetDbCache();
        reject(new Error("The local database is the wrong version or is missing stores."));
        return;
      }
      resolve(db);
    };
    request.onerror = () => {
      resetDbCache();
      reject(request.error ?? new Error("Could not open the local database."));
    };
    request.onblocked = () => {
      // Wait for other tabs (they close on versionchange). Do not reject yet;
      // the timeout on openDb will fire if they never release it.
    };
  });
}

function startOpen(ms: number): Promise<IDBDatabase> {
  if (disabled) return Promise.reject(new Error("The local database was cleared."));
  if (dbPromise) return dbPromise;
  const opening = openDbOnce(activeName);
  const timed = withTimeout(opening, ms, DB_OPEN_TIMEOUT).catch((error) => {
    suspect = true;
    if (dbPromise === timed) resetDbCache();
    void closeOpenConnection(opening);
    throw error;
  });
  dbPromise = timed;
  return timed;
}

export function openDb(): Promise<IDBDatabase> {
  return startOpen(OPEN_MS);
}

/** Switch to a brand-new database name so a blocked or half-deleted "shadow" DB cannot prevent a new vault. */
export async function rotateDatabase(): Promise<void> {
  await closeDatabase();
  disabled = false;
  suspect = false;
  activeName = nextDbName();
  pendingPointer = activeName;
  writeStoredName(activeName);
  resetDbCache();
  await startOpen(OPEN_MS);
}

/** After wipe clears storage, keep the fresh database name so the next load does not reopen a stuck "shadow" DB. */
export function persistDbPointer(): void {
  disabled = false;
  suspect = false;
  if (!pendingPointer) pendingPointer = nextDbName();
  activeName = pendingPointer;
  writeStoredName(activeName);
  pendingPointer = null;
  resetDbCache();
}

/** Open a database we can write to. Retries once, then rotates to a new name if it is still unusable. */
export async function prepareWritableDatabase(): Promise<void> {
  if (disabled || suspect) {
    await rotateDatabase();
    return;
  }
  const tryOpen = async (ms: number) => {
    resetDbCache();
    const db = await startOpen(ms);
    if (!hasStores(db)) throw new Error("The local database is the wrong version or is missing stores.");
  };
  try {
    await tryOpen(WRITE_OPEN_MS);
  } catch {
    await closeDatabase();
    try {
      await tryOpen(1_000);
    } catch {
      await rotateDatabase();
    }
  }
}

async function metaStore(mode: IDBTransactionMode) {
  const db = await openDb();
  return db.transaction("meta", mode).objectStore("meta");
}

export async function readVaultMeta(): Promise<VaultMeta | null> {
  const store = await metaStore("readonly");
  const value = await requestToPromise(store.get(META_KEY));
  return isVaultMeta(value) ? value : null;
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

function deleteOneDatabase(name: string): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const timer = setTimeout(finish, DELETE_MS);
    try {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => {
        clearTimeout(timer);
        finish();
      };
      request.onerror = () => {
        clearTimeout(timer);
        finish();
      };
      // Other tabs should close via onversionchange. Don't finish early on blocked.
      request.onblocked = () => undefined;
    } catch {
      clearTimeout(timer);
      finish();
    }
  });
}

export async function deleteDatabase(): Promise<void> {
  disableDatabase();
  await closeDatabase();
  const names = new Set<string>([activeName, DB_NAME]);
  try {
    const stored = localStorage.getItem(DB_NAME_KEY);
    if (stored && isDbName(stored)) names.add(stored);
  } catch {
    /* private mode */
  }
  await Promise.race([Promise.all([...names].map(deleteOneDatabase)), new Promise<void>((resolve) => setTimeout(resolve, DELETE_MS))]);
  pendingPointer = nextDbName();
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("The local write was aborted."));
    tx.onerror = () => reject(tx.error ?? new Error("The local write failed."));
  });
}
