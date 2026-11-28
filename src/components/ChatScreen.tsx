import { useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { MAX_INPUT_CHARS } from "../config";
import { cancelGeneration, generateReply, type ModelStatus } from "../lib/engine";
import { formatRemaining, TTL_OPTIONS, ttlIdFromMs, type TtlId } from "../lib/time";
import type { ChatMessage, ChatMeta, NetState } from "../types";
import { Seal, Wordmark } from "./Seal";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import { Textarea } from "./ui/textarea";

type Props = {
  chats: ChatMeta[];
  active: ChatMeta | null;
  messages: ChatMessage[];
  tombstone: boolean;
  model: ModelStatus;
  net: NetState;
  now: number;
  onOpenMonitor: () => void;
  onOpenSettings: () => void;
  onSelect: (id: string) => void;
  onNew: () => void;
  onRemove: (id: string) => void;
  onTtl: (id: string, ttlMs: number | null) => void;
  onSave: (id: string, messages: ChatMessage[], persist: boolean) => Promise<void>;
  onLock: () => void;
};

export function ChatScreen(props: Props) {
  const [draft, setDraft] = useState("");
  const [generating, setGenerating] = useState(false);
  const [chatsOpen, setChatsOpen] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const coarse = useRef(false);

  useEffect(() => {
    coarse.current = window.matchMedia("(pointer: coarse)").matches;
  }, []);

  useEffect(() => {
    if (!stick.current) return;
    const node = scroller.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [props.messages, generating]);

  const ready = props.model.phase === "ready";
  const remaining =
    props.active?.expiresAt != null ? formatRemaining(props.active.expiresAt - props.now) : null;

  async function send() {
    const text = draft.trim();
    const chat = props.active;
    if (!text || !chat || !ready || generating) return;
    setDraft("");
    setSendError(null);
    const user = { id: crypto.randomUUID(), role: "user" as const, content: text };
    const assistant = { id: crypto.randomUUID(), role: "assistant" as const, content: "" };
    const seeded = [...props.messages, user, assistant];
    setGenerating(true);
    await props.onSave(chat.id, seeded, true);
    try {
      const result = await generateReply(
        seeded.filter((message) => message.id !== assistant.id),
        (chunk) => {
          assistant.content += chunk;
          void props.onSave(chat.id, seeded.map((message) => (message.id === assistant.id ? { ...assistant } : message)), false);
        },
      );
      assistant.content = result.text || assistant.content;
      if (!assistant.content.trim()) {
        assistant.content = "Shadow returned an empty reply. Try asking again.";
      }
      await props.onSave(
        chat.id,
        seeded.map((message) => (message.id === assistant.id ? { ...assistant } : message)),
        true,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "The reply failed.";
      setSendError(message);
      assistant.content = assistant.content.trim() || `The reply stopped. ${message}`;
      await props.onSave(
        chat.id,
        seeded.map((item) => (item.id === assistant.id ? { ...assistant } : item)),
        true,
      );
    } finally {
      setGenerating(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || coarse.current) return;
    event.preventDefault();
    void send();
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void send();
  }

  return (
    <div className="flex h-dvh min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-3 pt-[max(0.75rem,env(safe-area-inset-top))] md:px-5">
        <Wordmark />
        <Button variant="ghost" size="sm" className="md:hidden" data-testid="open-chats" onClick={() => setChatsOpen(true)}>
          Chats
        </Button>
        <Button variant="outline" size="sm" data-testid="new-chat" onClick={() => void props.onNew()}>
          New
        </Button>
        <div className="ml-auto flex items-center gap-2">
          <Seal state={props.net} onClick={props.onOpenMonitor} />
          <Button variant="ghost" size="sm" onClick={props.onLock}>
            Lock
          </Button>
          <Button variant="ghost" size="icon" aria-label="Settings" data-testid="open-settings" onClick={props.onOpenSettings}>
            <span aria-hidden="true">⚙</span>
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-72 shrink-0 flex-col border-r border-line md:flex">
          <ChatList
            chats={props.chats}
            activeId={props.active?.id ?? null}
            now={props.now}
            onSelect={props.onSelect}
            onRemove={props.onRemove}
          />
        </aside>
        <section className="flex min-w-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3" data-testid="stats">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm text-paper">
                {props.model.phase === "ready" ? props.model.label : props.model.detail}
              </p>
              <p className="text-xs text-faint tabular-nums">
                {props.model.backend || "Starting"}
                {" · "}
                {props.model.tokensPerSec == null ? "— tok/s" : `${props.model.tokensPerSec.toFixed(1)} tok/s`}
              </p>
            </div>
            {props.active ? (
              <label className="flex items-center gap-2 text-sm text-muted">
                Self-destruct
                <select
                  data-testid="ttl"
                  className="h-10 rounded-md border border-line bg-ink-sunken px-2 text-paper"
                  value={ttlIdFromMs(props.active.ttlMs)}
                  onChange={(event) => {
                    const option = TTL_OPTIONS.find((item) => item.id === (event.target.value as TtlId));
                    if (!props.active || !option) return;
                    void props.onTtl(props.active.id, option.ms);
                  }}
                >
                  {TTL_OPTIONS.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {remaining ? (
              <p className="text-sm text-warn tabular-nums" data-testid="countdown">
                Deletes in {remaining}
              </p>
            ) : null}
          </div>
          {props.model.fallback && props.model.phase === "ready" ? (
            <p className="border-b border-line bg-ink-sunken px-4 py-2 text-sm leading-5 text-warn">
              This browser is using {props.model.label} on WASM because WebGPU is missing or failed. It is slower than Qwen2.5-0.5B. The fine-tune applies to the Qwen model when WebGPU is available.
            </p>
          ) : null}
          <div
            ref={scroller}
            data-testid="message-list"
            className="min-h-0 flex-1 overflow-y-auto px-4 py-5"
            onScroll={(event) => {
              const node = event.currentTarget;
              stick.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
            }}
          >
            {props.tombstone ? (
              <p data-testid="tombstone" className="font-serif text-2xl">
                That chat deleted itself.
              </p>
            ) : null}
            {!props.tombstone && props.messages.length === 0 ? (
              <p className="max-w-md font-serif text-2xl leading-snug text-paper">
                Ask below. The reply is computed on this device, then encrypted before it is saved.
              </p>
            ) : null}
            <div className="mx-auto flex max-w-2xl flex-col gap-5">
              {props.messages.map((message) => (
                <article
                  key={message.id}
                  data-testid={message.role === "assistant" ? "assistant-message" : "user-message"}
                  className={message.role === "user" ? "ml-auto max-w-[85%] rounded-2xl bg-ink-raised px-4 py-3" : "max-w-[90%]"}
                >
                  <p className="text-xs uppercase tracking-wide text-faint">{message.role === "user" ? "You" : "Shadow"}</p>
                  <p className={message.role === "assistant" ? "mt-1 whitespace-pre-wrap break-words font-serif text-lg leading-7" : "mt-1 whitespace-pre-wrap break-words text-sm leading-6"}>
                    {message.content || (generating ? "…" : "")}
                  </p>
                </article>
              ))}
            </div>
          </div>
          <form
            onSubmit={onSubmit}
            className="border-t border-line px-3 py-3"
            style={{ paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom) + var(--kb))" }}
          >
            {props.model.phase === "error" ? (
              <p className="mb-2 text-sm text-danger" data-testid="model-error">
                {props.model.error}
              </p>
            ) : null}
            {sendError ? <p className="mb-2 text-sm text-danger">{sendError}</p> : null}
            <div className="mx-auto flex max-w-2xl items-end gap-2">
              <Textarea
                data-testid="composer"
                rows={1}
                value={draft}
                maxLength={MAX_INPUT_CHARS}
                placeholder={ready ? "Message Shadow" : "The model is still loading"}
                disabled={!ready || props.tombstone || !props.active}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={onKeyDown}
              />
              {generating ? (
                <Button
                  variant="outline"
                  data-testid="stop"
                  onClick={() => cancelGeneration()}
                >
                  Stop
                </Button>
              ) : (
                <Button type="submit" data-testid="send" disabled={!ready || !draft.trim() || !props.active || props.tombstone}>
                  Send
                </Button>
              )}
            </div>
          </form>
        </section>
      </div>

      <Dialog open={chatsOpen} onOpenChange={setChatsOpen}>
        <DialogContent>
          <div className="px-5 py-5">
            <DialogTitle className="font-serif text-2xl">Chats</DialogTitle>
            <DialogDescription className="mt-1 text-sm text-muted">Encrypted on this device.</DialogDescription>
            <div className="mt-4 max-h-[50dvh] overflow-auto">
              <ChatList
                chats={props.chats}
                activeId={props.active?.id ?? null}
                now={props.now}
                onSelect={(id) => {
                  props.onSelect(id);
                  setChatsOpen(false);
                }}
                onRemove={props.onRemove}
              />
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ChatList({
  chats,
  activeId,
  now,
  onSelect,
  onRemove,
}: {
  chats: ChatMeta[];
  activeId: string | null;
  now: number;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  if (chats.length === 0) {
    return <p className="px-4 py-4 text-sm text-faint">No chats yet.</p>;
  }
  return (
    <ul className="flex flex-col gap-1 overflow-auto p-2">
      {chats.map((chat) => {
        const left = chat.expiresAt == null ? null : formatRemaining(chat.expiresAt - now);
        return (
          <li key={chat.id} className="flex items-stretch gap-1">
            <button
              type="button"
              onClick={() => onSelect(chat.id)}
              className={`min-w-0 flex-1 rounded-md px-3 py-2 text-left ${chat.id === activeId ? "bg-ink-sunken" : "hover:bg-ink-sunken/70"}`}
            >
              <span className="block truncate text-sm">{chat.title}</span>
              {left ? <span className="text-xs text-warn tabular-nums">Deletes in {left}</span> : null}
            </button>
            <button type="button" className="px-2 text-xs text-faint" aria-label={`Delete ${chat.title}`} onClick={() => void onRemove(chat.id)}>
              Delete
            </button>
          </li>
        );
      })}
    </ul>
  );
}
