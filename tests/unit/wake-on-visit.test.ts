import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOUD_PUBKEY } from "../../src/config";

const TUNNEL = "https://mins-featuring-munich-moses.trycloudflare.com";
const WAKE = "https://shadow-wake.example.workers.dev";

type Mock = {
  cfg: Record<string, unknown>;
  wakePosts: number;
  statusGets: number;
  statusUrl: string;
  statusGate: Promise<void> | null;
  healthUp: boolean;
  blocked?: boolean;
};

let mock: Mock;
let releaseStatus: () => void = () => undefined;

function gateStatus() {
  mock.statusGate = new Promise<void>((resolve) => {
    releaseStatus = () => {
      mock.statusGate = null;
      resolve();
    };
  });
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function settle(n = 20) {
  for (let i = 0; i < n; i++) await tick();
}

beforeEach(() => {
  vi.resetModules();
  mock = { cfg: { url: "", until: 0 }, wakePosts: 0, statusGets: 0, statusUrl: "", statusGate: null, healthUp: false };
  const win = { setTimeout: () => 0, clearTimeout: () => undefined } as unknown as Window;
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", { visibilityState: "visible", addEventListener: () => undefined });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("cloud.json")) return json(mock.cfg);
      if (url === `${WAKE}/wake` && init?.method === "POST") {
        mock.wakePosts += 1;
        return json({ ok: true, state: "waking" });
      }
      if (url === `${WAKE}/status`) {
        mock.statusGets += 1;
        if (mock.statusGate) await mock.statusGate;
        if (mock.blocked) return json({ state: "blocked" });
        return json(mock.statusUrl ? { state: "ready", url: mock.statusUrl } : { state: "waking" });
      }
      if (url === `${TUNNEL}/health`) {
        if (!mock.healthUp) throw new TypeError("fetch failed");
        return json({ ok: true, ready: true, pub: CLOUD_PUBKEY });
      }
      if (url === `${TUNNEL}/chat`) return new Response("nope", { status: 500 });
      throw new TypeError(`unexpected fetch ${url}`);
    }),
  );
});

afterEach(() => {
  releaseStatus();
  vi.unstubAllGlobals();
});

describe("wake on visit", () => {
  it("does not POST /wake when no wake URL is configured", async () => {
    const cloud = await import("../../src/lib/cloud");
    expect(await cloud.wakeOnVisit()).toBe(false);
    expect(await cloud.ensureAwake()).toBe(false);
    expect(mock.wakePosts).toBe(0);
    expect(mock.statusGets).toBe(0);

    const engine = await import("../../src/lib/engine");
    await engine.refreshCloud();
    await settle();
    expect(engine.getModelStatus().cloud).toBe("asleep");
    expect(mock.wakePosts).toBe(0);
  });

  it("opening the page starts a wake when configured and not ready, then goes online", async () => {
    mock.cfg = { url: "", until: 0, wake: WAKE };
    gateStatus();
    const engine = await import("../../src/lib/engine");
    void engine.refreshCloud();
    // The read-only status check during refresh is held; release it once (still asleep).
    await settle();
    releaseStatus();
    await settle();
    expect(mock.wakePosts).toBe(1);
    expect(engine.getModelStatus().cloud).not.toBe("online");

    // Server comes up: worker reports the tunnel and health holds the pinned key.
    mock.statusUrl = TUNNEL;
    mock.healthUp = true;
    await settle(200);
    // Poll interval is 3 s in real time; wait for the next poll.
    await vi.waitFor(() => expect(engine.getModelStatus().cloud).toBe("online"), { timeout: 8000 });
    expect(mock.wakePosts).toBe(1);
  }, 15_000);

  it("does not wake when the server is already up", async () => {
    mock.cfg = { url: "", until: 0, wake: WAKE };
    mock.statusUrl = TUNNEL;
    mock.healthUp = true;
    const engine = await import("../../src/lib/engine");
    await engine.refreshCloud();
    await settle();
    expect(engine.getModelStatus().cloud).toBe("online");
    expect(mock.wakePosts).toBe(0);
  });

  it("after a worker wake, refreshCloud keeps it online although cloud.json is empty", async () => {
    mock.cfg = { url: "", until: 0, wake: WAKE };
    mock.statusUrl = TUNNEL;
    mock.healthUp = true;
    const cloud = await import("../../src/lib/cloud");
    expect(await cloud.ensureAwake()).toBe(true);
    const engine = await import("../../src/lib/engine");
    await engine.refreshCloud();
    expect(engine.getModelStatus().cloud).toBe("online");
    await engine.refreshCloud();
    expect(engine.getModelStatus().cloud).toBe("online");
    expect(mock.wakePosts).toBe(0);
  });

  it("a send while waking waits on the same wake instead of starting another", async () => {
    mock.cfg = { url: "", until: 0, wake: WAKE };
    const cloud = await import("../../src/lib/cloud");
    const visit = cloud.wakeOnVisit();
    await settle();
    expect(mock.wakePosts).toBe(1);
    gateStatus();
    await settle();

    const engine = await import("../../src/lib/engine");
    const send = engine.generateReply([{ id: "u1", role: "user", content: "Hi", createdAt: 0 } as never], () => undefined);
    await settle();
    expect(engine.getModelStatus().cloud).toMatch(/^(checking|waking)$/);
    expect(mock.wakePosts).toBe(1);

    mock.statusUrl = TUNNEL;
    mock.healthUp = true;
    releaseStatus();
    expect(await visit).toBe(true);
    // The send continues on the same wake (mock /chat answers 500, so it surfaces a reply error).
    await expect(send).rejects.toThrow();
    expect(engine.getModelStatus().cloud).toBe("online");
    expect(mock.wakePosts).toBe(1);
  });

  it("a blocked wake ends in the could-not-start state, not endless starting, and a later check keeps it", async () => {
    mock.cfg = { url: "", until: 0, wake: WAKE };
    mock.blocked = true;
    const engine = await import("../../src/lib/engine");
    await engine.refreshCloud();
    await vi.waitFor(() => expect(engine.getModelStatus().cloud).toBe("unavailable"));
    await engine.refreshCloud();
    expect(engine.getModelStatus().cloud).toBe("unavailable");
    await expect(engine.generateReply([{ id: "u", role: "user", content: "Hi" } as never], () => undefined)).rejects.toThrow("unavailable");
    expect(engine.getModelStatus().cloud).toBe("unavailable");
    expect(engine.friendlyReplyError(new Error("unavailable"))).toMatch(/couldn't start/);
  });

  it("a scheduled cloud.json url still works without a wake URL", async () => {
    mock.cfg = { url: TUNNEL, until: Date.now() + 60_000 };
    mock.healthUp = true;
    const engine = await import("../../src/lib/engine");
    await engine.refreshCloud();
    expect(engine.getModelStatus().cloud).toBe("online");
    expect(mock.wakePosts).toBe(0);
  });
});
