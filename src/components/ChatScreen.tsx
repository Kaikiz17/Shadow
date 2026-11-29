import { useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { MAX_INPUT_CHARS } from "../config";
import { cancelGeneration, friendlyReplyError, generateReply, localMode, retryModel, setMode, type ModelStatus } from "../lib/engine";
import { ACCEPT, AttachmentError, attachmentNote, readAttachment } from "../lib/files";
import { DownloadProgress } from "./DownloadProgress";
import { formatRemaining, TTL_OPTIONS, ttlIdFromMs, type TtlId } from "../lib/time";
import type { Attachment, ChatMessage, ChatMeta, NetState } from "../types";
import { Seal, Wordmark } from "./Seal";
import { Markdown } from "./Markdown";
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
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [lastFailed, setLastFailed] = useState<{ text: string; attachment: Attachment | null } | null>(null);
  /** The failed send was only waiting for Shadow to start: resend it by itself once ready. */
  const [pendingWake, setPendingWake] = useState<{ drop: string[] } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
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

  const cloudReady = props.model.mode === "cloud" && props.model.cloud === "online";
  const local = localMode();
  const localReady = local && props.model.phase === "ready";
  const ready = cloudReady || localReady || (!local && !props.tombstone);
  const waking = !cloudReady && !localReady && !local;
  const starting = waking && props.model.cloud === "waking";
  const couldNotStart = waking && props.model.cloud === "unavailable";
  const wasStarting = useRef(false);

  // Ready after a start: resend a message that was waiting, and (only if already allowed) notify.
  useEffect(() => {
    if (starting) wasStarting.current = true;
    if (!cloudReady) return;
    if (wasStarting.current) {
      wasStarting.current = false;
      try {
        if (typeof Notification !== "undefined" && Notification.permission === "granted" && document.visibilityState === "hidden") {
          new Notification("Shadow is ready", { body: generating || pendingWake ? "Your message is being answered." : "You can send a message now." });
        }
      } catch {
        /* notifications unavailable */
      }
    }
    if (pendingWake && lastFailed && !generating) {
      const drop = pendingWake.drop;
      setPendingWake(null);
      void send({ ...lastFailed, drop });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cloudReady, starting, pendingWake, lastFailed, generating]);
  const remaining =
    props.active?.expiresAt != null ? formatRemaining(props.active.expiresAt - props.now) : null;

  async function send(retry?: { text: string; attachment: Attachment | null; drop?: string[] }) {
    const text = retry ? retry.text : draft.trim();
    const file = retry ? retry.attachment : attachment;
    const chat = props.active;
    if ((!text && !file) || !chat || !ready || generating) return;
    if (!retry) {
      setDraft("");
      setAttachment(null);
    }
    setSendError(null);
    setLastFailed(null);
    setPendingWake(null);
    const user: ChatMessage = { id: crypto.randomUUID(), role: "user", content: text };
    if (file) {
      user.attachment = file;
      if (file.kind === "image" && !text) user.content = "What is in this picture?";
    }
    const assistant = { id: crypto.randomUUID(), role: "assistant" as const, content: "" };
    const base = retry?.drop ? props.messages.filter((message) => !retry.drop?.includes(message.id)) : props.messages;
    const seeded = [...base, user, assistant];
    setGenerating(true);
    await props.onSave(chat.id, seeded, true);
    try {
      const result = await generateReply(
        seeded.filter((message) => message.id !== assistant.id),
        (chunk) => {
          assistant.content += chunk;
          void props.onSave(chat.id, seeded.map((message) => (message.id === assistant.id ? { ...assistant } : message)), false);
        },
        () => {
          assistant.content = "";
        },
      );
      assistant.content = result.text || assistant.content;
      if (result.receipt) (assistant as ChatMessage).receipt = result.receipt;
      if (!assistant.content.trim()) {
        assistant.content = "Shadow has nothing to add. Try asking again.";
      }
      await props.onSave(
        chat.id,
        seeded.map((message) => (message.id === assistant.id ? { ...assistant } : message)),
        true,
      );
    } catch (error) {
      const message = friendlyReplyError(error);
      setSendError(message);
      setLastFailed({ text, attachment: file ?? null });
      if (error instanceof Error && /^(waking|unavailable)$/.test(error.message)) setPendingWake({ drop: [user.id, assistant.id] });
      assistant.content = assistant.content.trim() || message;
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

  function onPick(file: File | undefined) {
    if (!file) return;
    void readAttachment(file).then(setAttachment, (error) => {
      setSendError(error instanceof AttachmentError ? error.message : "That file could not be read.");
    });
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
          {local ? <ModeSwitch model={props.model} /> : null}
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
            <div className="min-w-0 w-full flex-1 sm:w-auto">
              <p className={"text-sm text-paper " + (waking ? "leading-5" : "truncate")} data-testid="model-name">
                {starting ? "Shadow is starting up — one moment" : couldNotStart ? "Shadow couldn't start right now" : waking ? "Shadow is waking up — one moment" : "Shadow"}
              </p>
              <p className="text-xs text-faint tabular-nums" data-testid="status-line" aria-live="polite">
                {cloudReady ? "Encrypted · not stored" : starting ? (generating ? "Your message will be answered as soon as it's ready" : "Usually ready in 2–3 minutes. You can type now") : couldNotStart ? "Try again in a few minutes" : waking ? "Try sending a message" : localReady ? "On this device" : props.model.phase === "error" ? "Not ready" : "Getting ready"}
              </p>
              {waking && !couldNotStart ? (
                <div className="shadow-wake-bar mt-2 max-w-xs" data-testid="asleep-state" aria-hidden="true">
                  <span />
                </div>
              ) : null}
              {local && props.model.upgrade ? (
                <p className="text-xs text-faint tabular-nums" data-testid="upgrade-progress">
                  Downloading: {Math.round(props.model.upgrade.loaded / 1e6)} of {Math.round(props.model.upgrade.total / 1e6)} MB · keep this screen on
                </p>
              ) : null}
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
                This chat deleted itself.
              </p>
            ) : null}
            {!props.tombstone && props.messages.length === 0 ? (
              <p className="max-w-md font-serif text-2xl leading-snug text-paper">
                Ask below. Replies are encrypted and not stored.
              </p>
            ) : null}
            <div className="mx-auto flex max-w-2xl flex-col gap-5">
              {props.messages.map((message) => (
                <article
                  key={message.id}
                  style={{ animation: "shadow-rise 220ms ease-out" }}
                  data-testid={message.role === "assistant" ? "assistant-message" : "user-message"}
                  className={message.role === "user" ? "ml-auto max-w-[85%] rounded-2xl bg-ink-raised px-4 py-3" : "max-w-[90%]"}
                >
                  <p className="text-xs uppercase tracking-wide text-faint">{message.role === "user" ? "You" : "Shadow"}</p>
                  {message.attachment ? <AttachmentChip attachment={message.attachment} /> : null}
                  <p className={message.role === "assistant" ? "mt-1 whitespace-pre-wrap break-words font-serif text-lg leading-7" : "mt-1 whitespace-pre-wrap break-words text-sm leading-6"}>
                    {message.content ? (message.role === "assistant" ? <Markdown text={message.content} /> : message.content) : generating ? <span className="animate-pulse" data-testid="typing">…</span> : ""}
                  </p>
                  {message.receipt ? <ReceiptTag receipt={message.receipt} /> : null}
                </article>
              ))}
            </div>
          </div>
          <form
            onSubmit={onSubmit}
            className="border-t border-line px-3 py-3"
            style={{ paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom) + var(--kb))" }}
          >
            {local && props.model.phase === "loading" ? <DownloadProgress model={props.model} className="mx-auto mb-3 max-w-2xl" /> : null}
            {props.model.phase === "error" ? (
              <div className="mx-auto mb-2 flex max-w-2xl items-center gap-3">
                <p className="flex-1 text-sm text-danger" data-testid="model-error">
                  {props.model.error}
                </p>
                <Button size="sm" variant="outline" data-testid="model-retry" onClick={() => retryModel()}>
                  Retry
                </Button>
              </div>
            ) : null}
            {sendError ? (
              <div className="mx-auto mb-2 flex max-w-2xl items-center gap-3">
                <p className={"flex-1 text-sm " + (pendingWake && !couldNotStart ? "text-muted" : "text-danger")} data-testid="send-error">{sendError}</p>
                {lastFailed && ready ? (
                  <Button size="sm" variant="outline" data-testid="send-retry" onClick={() => void send(lastFailed)}>
                    Try again
                  </Button>
                ) : null}
              </div>
            ) : null}
            {attachment ? (
              <div className="mx-auto mb-2 flex max-w-2xl items-start gap-2" data-testid="pending-attachment">
                <div className="min-w-0 flex-1">
                  <AttachmentChip attachment={attachment} />
                  {attachmentNote(attachment) ? <p className="mt-1 text-xs text-faint">{attachmentNote(attachment)}</p> : null}
                </div>
                <Button size="sm" variant="ghost" aria-label="Remove file" onClick={() => setAttachment(null)}>
                  ✕
                </Button>
              </div>
            ) : null}
            <div className="mx-auto flex max-w-2xl items-end gap-2">
              <input
                ref={fileInput}
                type="file"
                accept={ACCEPT}
                className="hidden"
                data-testid="file-input"
                onChange={(event) => {
                  const picked = event.target.files?.[0];
                  event.target.value = "";
                  onPick(picked);
                }}
              />
              <Button
                variant="outline"
                size="icon"
                aria-label="Attach a photo or file"
                data-testid="attach"
                disabled={props.tombstone || !props.active || generating}
                onClick={() => fileInput.current?.click()}
              >
                <span aria-hidden="true">＋</span>
              </Button>
              <Textarea
                data-testid="composer"
                rows={1}
                value={draft}
                maxLength={MAX_INPUT_CHARS}
                placeholder={props.tombstone ? "This chat has ended" : "Message Shadow"}
                disabled={props.tombstone || !props.active || generating || (local && !cloudReady && props.model.phase !== "ready")}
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
                <Button type="submit" data-testid="send" disabled={generating || (!draft.trim() && !attachment) || !props.active || props.tombstone || (local && !cloudReady && props.model.phase !== "ready")}>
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
            <DialogDescription className="mt-1 text-sm text-muted">Encrypted · not stored.</DialogDescription>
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

function AttachmentChip({ attachment }: { attachment: Attachment }) {
  return (
    <div className="mt-1 inline-flex max-w-full items-center gap-2 rounded-md border border-line bg-ink-sunken px-2 py-1 text-xs text-muted" data-testid="attachment-chip">
      {attachment.thumb ? <img src={attachment.thumb} alt="" className="h-12 w-12 rounded object-cover" /> : <span aria-hidden="true">📄</span>}
      <span className="truncate">{attachment.name}</span>
    </div>
  );
}

function ModeSwitch({ model }: { model: ModelStatus }) {
  const cloud = model.mode === "cloud";
  const dot = !cloud ? "bg-seal" : model.cloud === "online" ? "bg-seal" : model.cloud === "checking" || model.cloud === "waking" ? "bg-warn animate-pulse" : "bg-faint";
  return (
    <div role="group" aria-label="Where replies are written" data-testid="mode-switch" className="inline-flex h-10 items-center rounded-full border border-line p-1 text-xs">
      {(["cloud", "local"] as const).map((mode) => (
        <button
          key={mode}
          type="button"
          data-testid={`mode-${mode}`}
          aria-pressed={model.mode === mode}
          onClick={() => setMode(mode)}
          className={
            "inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 transition-colors duration-200 " +
            (model.mode === mode ? "bg-ink-raised text-paper" : "text-faint hover:text-paper")
          }
        >
          {model.mode === mode ? <span className={"h-1.5 w-1.5 rounded-full " + dot} /> : null}
          {mode === "cloud" ? "Cloud" : "On-device"}
        </button>
      ))}
    </div>
  );
}

function ReceiptTag({ receipt: _receipt }: { receipt: NonNullable<ChatMessage["receipt"]> }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-2 text-xs text-faint">
      <button type="button" data-testid="receipt" onClick={() => setOpen(!open)} className="rounded-full border border-line px-2 py-0.5 transition-colors hover:text-paper">
        Encrypted · not stored
      </button>
      {open ? (
        <div data-testid="receipt-detail" className="mt-2 max-w-md rounded-lg border border-line bg-ink-sunken p-3 leading-5">
          <p>Your message left this device only as encrypted data, and nothing was kept.</p>
          <p className="mt-1">The lock was made here, for this conversation. Your copy is saved encrypted on this device.</p>
        </div>
      ) : null}
    </div>
  );
}
