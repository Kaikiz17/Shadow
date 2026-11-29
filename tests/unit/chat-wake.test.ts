// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import type { ChatMessage } from "../../src/types";

const gen = vi.fn();
vi.mock("../../src/lib/engine", () => ({
  cancelGeneration: () => undefined,
  retryModel: () => undefined,
  setMode: () => undefined,
  localMode: () => false,
  generateReply: (...args: unknown[]) => gen(...args),
  friendlyReplyError: (error: unknown) => {
    const m = error instanceof Error ? error.message : "";
    if (m === "unavailable") return "Shadow couldn't start right now. Try again in a few minutes.";
    if (m === "waking") return "Shadow is waking up — one moment. Try again shortly.";
    return "The reply didn't finish. Tap Try again.";
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { ChatScreen } = await import("../../src/components/ChatScreen");

let root: Root;
let host: HTMLDivElement;
let messages: ChatMessage[];
let cloud: string;

function render() {
  const props = {
    chats: [{ id: "c1", title: "", createdAt: 0, updatedAt: 0, ttlMs: null, expiresAt: null }],
    active: { id: "c1", title: "", createdAt: 0, updatedAt: 0, ttlMs: null, expiresAt: null },
    messages,
    tombstone: false,
    model: { phase: "ready", mode: "cloud", cloud, upgrade: null, error: null },
    net: {},
    now: 0,
    onOpenMonitor: () => undefined,
    onOpenSettings: () => undefined,
    onSelect: () => undefined,
    onNew: () => undefined,
    onRemove: () => undefined,
    onTtl: () => undefined,
    onSave: async (_id: string, next: ChatMessage[]) => {
      messages = next;
      queueMicrotask(() => render());
    },
    onLock: () => undefined,
  };
  root.render(createElement(ChatScreen, props as never));
}
const q = (id: string) => host.querySelector(`[data-testid="${id}"]`);
const flush = async () => {
  for (let i = 0; i < 10; i++) await act(async () => await new Promise((r) => setTimeout(r, 0)));
};

beforeEach(async () => {
  gen.mockReset();
  messages = [];
  cloud = "asleep";
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never;
  Element.prototype.scrollIntoView = () => undefined;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => render());
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function sendWithPhoto(text: string) {
  // Put a photo on the composer through the component's own state path: send via retry-less submit.
  const ta = q("composer") as HTMLTextAreaElement;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(ta, text);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => (q("send") as HTMLButtonElement).click());
  await flush();
}

describe("chat while Shadow starts", () => {
  it("starting shows the calm starting copy with the bar, never the red error", async () => {
    cloud = "waking";
    await act(async () => render());
    expect(q("model-name")!.textContent).toBe("Shadow is starting up — one moment");
    expect(q("asleep-state")).not.toBeNull();
    expect(q("send-error")).toBeNull();
    expect(host.textContent).not.toMatch(/cloud|gpu|server|model|vast|cloudflare/i);
  });

  it("could not start: honest copy, no endless bar", async () => {
    cloud = "unavailable";
    await act(async () => render());
    expect(q("model-name")!.textContent).toBe("Shadow couldn't start right now");
    expect(q("status-line")!.textContent).toBe("Try again in a few minutes");
    expect(q("asleep-state")).toBeNull();
    gen.mockRejectedValueOnce(new Error("unavailable"));
    await sendWithPhoto("hi");
    expect(q("send-error")!.textContent).toMatch(/couldn't start/);
    expect(q("send-error")!.className).toContain("text-danger");
  });

  it("a message that waited is answered once ready, photo kept, no duplicate pair", async () => {
    const input = q("file-input") as HTMLInputElement;
    const file = new File(["note body"], "note.txt", { type: "text/plain" });
    Object.defineProperty(input, "files", { value: [file] });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    await flush();
    expect(q("pending-attachment")).not.toBeNull();
    gen.mockRejectedValueOnce(new Error("waking"));
    await sendWithPhoto("what is this");
    expect(q("send-error")!.className).toContain("text-muted");
    expect(q("send-error")!.className).not.toContain("text-danger");
    gen.mockResolvedValueOnce({ text: "A photo.", tokens: 2, tokensPerSec: 1 });
    cloud = "online";
    await act(async () => render());
    await flush();
    expect(gen).toHaveBeenCalledTimes(2);
    const resent = gen.mock.calls[1][0] as ChatMessage[];
    expect(resent[resent.length - 1].attachment?.name).toBe("note.txt");
    expect(q("status-line")!.textContent).toBe("Encrypted · not stored");
    expect(q("model-name")!.textContent).toBe("Shadow");
    expect(messages.filter((m) => m.role === "user")).toHaveLength(1);
    expect(messages.filter((m) => m.role === "assistant")).toHaveLength(1);
    expect(messages[messages.length - 1].content).toBe("A photo.");
    expect(q("send-error")).toBeNull();
  });
});
