import { useCallback, useEffect, useRef, useState } from "react";
import { PBKDF2_ITERATIONS, VERIFIER_TEXT, decryptUtf8, deriveKey, encryptUtf8 } from "../lib/crypto";
import {
  createChat,
  deleteChat,
  deleteDatabase,
  deleteExpired,
  hasVault,
  listChats,
  readVaultMeta,
  saveChatMessages,
  setChatTtl,
  writeVaultMeta,
} from "../lib/db";
import { cancelGeneration } from "../lib/engine";
import type { ChatMessage, ChatMeta } from "../types";

export type VaultPhase = "boot" | "create" | "unlock" | "ready";

type CachedChat = { meta: ChatMeta; messages: ChatMessage[] };

function sortChats(chats: ChatMeta[]): ChatMeta[] {
  return [...chats].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function useVault() {
  const keyRef = useRef<CryptoKey | null>(null);
  const cacheRef = useRef(new Map<string, CachedChat>());
  const activeRef = useRef<string | null>(null);
  const [phase, setPhase] = useState<VaultPhase>("boot");
  const [chats, setChats] = useState<ChatMeta[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [tombstone, setTombstone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const remember = useCallback((items: CachedChat[], selectId?: string | null) => {
    cacheRef.current = new Map(items.map((item) => [item.meta.id, item]));
    const metas = sortChats(items.map((item) => item.meta));
    setChats(metas);
    const nextId = selectId === undefined ? (metas[0]?.id ?? null) : selectId;
    activeRef.current = nextId;
    setActiveId(nextId);
    setMessages(nextId ? (cacheRef.current.get(nextId)?.messages ?? []) : []);
  }, []);

  useEffect(() => {
    let cancelled = false;
    hasVault()
      .then((exists) => {
        if (!cancelled) setPhase(exists ? "unlock" : "create");
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setError(reason instanceof Error ? reason.message : "This browser blocked local storage.");
        setPhase("create");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const purge = useCallback(async () => {
    const removed = await deleteExpired(Date.now());
    if (removed.length === 0) return;
    for (const id of removed) cacheRef.current.delete(id);
    setChats((current) => current.filter((chat) => !removed.includes(chat.id)));
    if (activeRef.current && removed.includes(activeRef.current)) {
      cancelGeneration();
      activeRef.current = null;
      setActiveId(null);
      setMessages([]);
      setTombstone(true);
    }
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void purge().catch(() => undefined);
    }, 1000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void purge().catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [purge]);

  async function createVault(passphrase: string, confirm: string) {
    setError(null);
    if (passphrase.length < 8) {
      setError("Use at least 8 characters. This passphrase is not stored.");
      return;
    }
    if (passphrase !== confirm) {
      setError("Those two passphrases don't match.");
      return;
    }
    setBusy(true);
    try {
      if (await hasVault()) {
        setPhase("unlock");
        setError("A vault already exists on this device. Unlock it, or wipe Shadow first.");
        return;
      }
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const key = await deriveKey(passphrase, salt, PBKDF2_ITERATIONS);
      const verifier = await encryptUtf8(key, VERIFIER_TEXT);
      await writeVaultMeta({ salt, iterations: PBKDF2_ITERATIONS, iv: verifier.iv, verifier: verifier.ciphertext });
      keyRef.current = key;
      const created = await createChat(key);
      setTombstone(false);
      remember([created]);
      setPhase("ready");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not create the vault.");
    } finally {
      setBusy(false);
    }
  }

  async function unlock(passphrase: string) {
    setError(null);
    setBusy(true);
    try {
      const meta = await readVaultMeta();
      if (!meta) {
        setPhase("create");
        return;
      }
      const key = await deriveKey(passphrase, meta.salt, meta.iterations);
      try {
        const text = await decryptUtf8(key, { iv: meta.iv, ciphertext: meta.verifier });
        if (text !== VERIFIER_TEXT) throw new Error("mismatch");
      } catch {
        setError("That passphrase does not unlock the chats on this device.");
        return;
      }
      keyRef.current = key;
      await purge();
      const items = await listChats(key);
      if (items.length === 0) {
        const created = await createChat(key);
        items.push(created);
      }
      setTombstone(false);
      remember(items);
      setPhase("ready");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not unlock.");
    } finally {
      setBusy(false);
    }
  }

  function lock() {
    cancelGeneration();
    keyRef.current = null;
    cacheRef.current.clear();
    activeRef.current = null;
    setChats([]);
    setActiveId(null);
    setMessages([]);
    setTombstone(false);
    setPhase("unlock");
  }

  function selectChat(id: string) {
    if (id === activeRef.current) return;
    cancelGeneration();
    const cached = cacheRef.current.get(id);
    activeRef.current = id;
    setActiveId(id);
    setMessages(cached?.messages ?? []);
    setTombstone(false);
  }

  async function newChat() {
    const key = keyRef.current;
    if (!key) return;
    cancelGeneration();
    const created = await createChat(key);
    cacheRef.current.set(created.meta.id, created);
    setChats((current) => sortChats([created.meta, ...current.filter((chat) => chat.id !== created.meta.id)]));
    activeRef.current = created.meta.id;
    setActiveId(created.meta.id);
    setMessages([]);
    setTombstone(false);
  }

  async function removeChat(id: string) {
    cancelGeneration();
    await deleteChat(id);
    cacheRef.current.delete(id);
    const remaining = sortChats(
      [...cacheRef.current.values()].map((item) => item.meta).filter((chat) => chat.id !== id),
    );
    setChats(remaining);
    if (activeRef.current === id) {
      const next = remaining[0]?.id ?? null;
      activeRef.current = next;
      setActiveId(next);
      setMessages(next ? (cacheRef.current.get(next)?.messages ?? []) : []);
      setTombstone(next == null);
    }
  }

  async function setTtl(id: string, ttlMs: number | null) {
    const updated = await setChatTtl(id, ttlMs);
    if (!updated) return;
    const cached = cacheRef.current.get(id);
    if (!cached) return;
    const meta = { ...cached.meta, ttlMs: updated.ttlMs, expiresAt: updated.expiresAt, updatedAt: updated.updatedAt };
    cacheRef.current.set(id, { ...cached, meta });
    setChats((current) => sortChats(current.map((chat) => (chat.id === id ? meta : chat))));
  }

  async function saveMessages(id: string, next: ChatMessage[], persist: boolean) {
    const cached = cacheRef.current.get(id);
    if (!cached) return;
    const meta = { ...cached.meta, updatedAt: Date.now() };
    cacheRef.current.set(id, { meta, messages: next });
    if (activeRef.current === id) {
      setMessages(next);
      setChats((current) => sortChats(current.map((chat) => (chat.id === id ? { ...chat, updatedAt: meta.updatedAt } : chat))));
    }
    if (!persist) return;
    const key = keyRef.current;
    if (!key) return;
    const saved = await saveChatMessages(key, id, next);
    if (!saved) return;
    const latest = cacheRef.current.get(id);
    if (!latest) return;
    const merged = { ...latest.meta, ...saved, title: saved.title };
    cacheRef.current.set(id, { meta: merged, messages: latest.messages });
    setChats((current) => sortChats(current.map((chat) => (chat.id === id ? merged : chat))));
  }

  /** Forgot passphrase: delete the encrypted chats and vault check. Cached model files are kept. */
  async function resetVault() {
    cancelGeneration();
    setBusy(true);
    try {
      await deleteDatabase();
      keyRef.current = null;
      cacheRef.current = new Map();
      activeRef.current = null;
      setChats([]);
      setActiveId(null);
      setMessages([]);
      setTombstone(false);
      setError(null);
      setPhase("create");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not delete the vault.");
    } finally {
      setBusy(false);
    }
  }

  const active = chats.find((chat) => chat.id === activeId) ?? null;

  return {
    phase,
    chats,
    active,
    activeId,
    messages,
    tombstone,
    error,
    busy,
    createVault,
    unlock,
    lock,
    resetVault,
    selectChat,
    newChat,
    removeChat,
    setTtl,
    saveMessages,
  };
}
