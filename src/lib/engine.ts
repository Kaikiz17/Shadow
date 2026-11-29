import { CONTEXT_CHAR_BUDGET, MAX_NEW_TOKENS, REMOTE_REPOS, pagesLoadsFromHuggingFace } from "../config";
import { CLOUD_PROMPT, PERSONA_PROMPT } from "../persona";
import { CloudError, checkCloud, cloudReply, ensureAwake, hasWakeEndpoint, wakeInFlight, wakeOnVisit, type CloudState, type Receipt } from "./cloud";
import {
  MODELS,
  deviceSignature,
  forcedCandidate,
  parseOverrides,
  pickFromBenchmarks,
  threadCount,
  upgradeCandidates,
  type Candidate,
} from "./chooser";
import { imageDataUrl } from "./files";
import type { ChatMessage } from "../types";

export type ModelChoice = "smart" | "fast";

export type ModelStatus = {
  phase: "loading" | "ready" | "error";
  label: string;
  backend: "WebGPU" | "WASM" | "";
  detail: string;
  progress: number | null;
  loadedBytes: number | null;
  totalBytes: number | null;
  downloading: boolean;
  error: string | null;
  fallback: boolean;
  tier: "smart" | "fast" | null;
  choice: ModelChoice;
  tokensPerSec: number | null;
  lastTokens: number | null;
  firstTokenMs: number | null;
  /** Smart model downloading in the background while Lite answers. */
  upgrade: { label: string; loaded: number; total: number } | null;
  note: string | null;
  /** Diagnostics for the ?debug=1 panel. */
  repo: string;
  dtype: string;
  threadsInUse: number | null;
  lastError: string | null;
  forced: string | null;
  /** "cloud" = use Shadow Cloud when it is awake; "local" = on-device only. */
  mode: "cloud" | "local";
  cloud: CloudState;
};

type Plan = {
  tier: "smart" | "fast";
  label: string;
  localDir: string;
  repo: string;
  dtype: string;
  device: "webgpu" | "wasm";
  threads: number;
  bytes: number;
  externalData?: boolean;
};

const CHOICE_KEY = "shadow-model-choice";
const FIRST_TOKEN_MS = 25_000;
const STALL_MS = 20_000;
const LOAD_STALL_MS = 120_000;

const listeners = new Set<(status: ModelStatus) => void>();

const overrides = parseOverrides(typeof location === "undefined" ? "" : location.search);
export function debugMode(): boolean {
  return overrides.debug;
}

/** On-device model UI and loading are hidden unless ?local=1 or ?debug=1. */
export function localMode(): boolean {
  return overrides.local;
}

const MODE_KEY = "shadow-mode";
function readMode(): "cloud" | "local" {
  if (!localMode()) return "cloud";
  try {
    return localStorage.getItem(MODE_KEY) === "local" ? "local" : "cloud";
  } catch {
    return "cloud";
  }
}

let cloudTimer = 0;
let cloudChecking: Promise<void> | null = null;
let visitWakeStarted = false;
/** A sent message is waiting on a wake; that send reports the outcome itself. */
let busyWaking = false;
/** Checks whether Shadow Cloud is awake. In the default UI, a missed check shows the waking state instead of loading a local model. */
export function refreshCloud(): Promise<void> {
  if (status.mode !== "cloud" || overrides.force || overrides.model) {
    if (status.cloud !== "off") emit({ cloud: "off" });
    return Promise.resolve();
  }
  if (cloudChecking) return cloudChecking;
  if (status.cloud !== "online" && status.cloud !== "waking" && status.cloud !== "unavailable") emit({ cloud: "checking" });
  cloudChecking = checkCloud()
    .then((ok) => {
      if (status.mode !== "cloud") return;
      // While a wake runs, or after one honestly failed, a missed check must not flip the
      // status back to the plain asleep state.
      if (ok) emit({ cloud: "online" });
      else if (status.cloud !== "waking" && status.cloud !== "unavailable") emit({ cloud: "asleep" });
      // Wake on visit: once per page load, start waking in the background so it is
      // often ready by the time the first message is sent. Only with a wake worker configured.
      if (!ok && !visitWakeStarted && hasWakeEndpoint()) {
        visitWakeStarted = true;
        emit({ cloud: "waking" });
        void wakeOnVisit().then((woke) => {
          if (status.mode !== "cloud") return;
          if (woke) {
            if (status.cloud !== "online") emit({ cloud: "online" });
          } else if (status.cloud === "waking" && !busyWaking) emit({ cloud: "unavailable" });
        });
      }
    })
    .finally(() => {
      cloudChecking = null;
      window.clearTimeout(cloudTimer);
      if (status.mode === "cloud") cloudTimer = window.setTimeout(() => void refreshCloud(), status.cloud === "online" ? 120_000 : 60_000);
    });
  return cloudChecking;
}

export function setMode(mode: "cloud" | "local"): void {
  if (mode === "local" && !localMode()) return;
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    /* private mode */
  }
  emit({ mode, cloud: mode === "cloud" ? status.cloud : "off" });
  if (mode === "cloud") void refreshCloud();
  else window.clearTimeout(cloudTimer);
}

function readChoice(): ModelChoice {
  try {
    const value = localStorage.getItem(CHOICE_KEY);
    return value === "fast" ? "fast" : "smart";
  } catch {
    return "smart";
  }
}

let status: ModelStatus = {
  phase: "loading",
  label: "",
  backend: "",
  detail: "Preparing the model",
  progress: null,
  loadedBytes: null,
  totalBytes: null,
  downloading: false,
  error: null,
  fallback: false,
  tier: null,
  choice: readChoice(),
  tokensPerSec: null,
  lastTokens: null,
  firstTokenMs: null,
  upgrade: null,
  note: null,
  repo: "",
  dtype: "",
  threadsInUse: null,
  lastError: null,
  forced: null,
  mode: readMode(),
  cloud: "off",
};

let worker: Worker | null = null;
let current: Plan | null = null;
let loadPromise: Promise<void> | null = null;
let busy = false;
let genSeq = 0;
let activeGen: { id: number; cancel: () => void } | null = null;

function emit(patch: Partial<ModelStatus>) {
  status = { ...status, ...patch };
  for (const listener of listeners) listener(status);
  syncWakeLock();
}

export function getModelStatus(): ModelStatus {
  return status;
}

export function subscribeModel(listener: (next: ModelStatus) => void): () => void {
  listeners.add(listener);
  listener(status);
  return () => listeners.delete(listener);
}

/* ---------- wake lock while downloading ---------- */
type Sentinel = { release: () => Promise<void>; released?: boolean };
let wakeLock: Sentinel | null = null;
let wakePending = false;
function syncWakeLock() {
  const want = (status.phase === "loading" || status.upgrade != null) && document.visibilityState === "visible";
  const nav = navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<Sentinel> } };
  if (want && !wakeLock && !wakePending && nav.wakeLock) {
    wakePending = true;
    nav.wakeLock
      .request("screen")
      .then((lock) => {
        wakeLock = lock;
        if (status.phase !== "loading" && !status.upgrade) void releaseWake();
      })
      .catch(() => undefined)
      .finally(() => {
        wakePending = false;
      });
  } else if (!want && wakeLock) {
    void releaseWake();
  }
}
async function releaseWake() {
  const lock = wakeLock;
  wakeLock = null;
  try {
    await lock?.release();
  } catch {
    /* already released */
  }
}
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (wakeLock?.released) wakeLock = null;
    syncWakeLock();
  });
}

/* ---------- device checks ---------- */
function asset(path: string): string {
  return `${import.meta.env.BASE_URL}${path.replace(/^\//, "")}`;
}

let loggedOneThread = false;
function defaultThreads(): number {
  const isolated = Boolean(globalThis.crossOriginIsolated);
  const n = threadCount(isolated, navigator.hardwareConcurrency);
  if (n === 1 && !loggedOneThread) {
    loggedOneThread = true;
    console.info(
      isolated
        ? "Shadow: WASM on 1 thread because this device reports 1 CPU core."
        : `Shadow: WASM on 1 thread because the page is not cross-origin isolated (SharedArrayBuffer ${typeof SharedArrayBuffer}).`,
    );
  }
  return n;
}

export type GpuInfo = {
  present: boolean;
  adapter: boolean;
  f16: boolean;
  info: string;
  maxBufferSize: number | null;
  maxStorageBufferBindingSize: number | null;
  error: string | null;
};
let gpuInfo: GpuInfo | null = null;

type Adapter = {
  features: Set<string>;
  limits: { maxBufferSize: number; maxStorageBufferBindingSize: number };
  info?: { vendor?: string; architecture?: string; device?: string; description?: string };
};

/** Probes WebGPU once: adapter, limits and shader-f16. Never throws. */
export async function probeGpu(): Promise<GpuInfo> {
  if (gpuInfo) return gpuInfo;
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<Adapter | null> } }).gpu;
  const result: GpuInfo = { present: Boolean(gpu), adapter: false, f16: false, info: "", maxBufferSize: null, maxStorageBufferBindingSize: null, error: null };
  if (gpu) {
    try {
      const adapter = await gpu.requestAdapter();
      if (adapter) {
        result.adapter = true;
        result.f16 = adapter.features.has("shader-f16");
        const i = adapter.info ?? {};
        result.info = [i.vendor, i.architecture, i.device, i.description].filter(Boolean).join(" / ") || "(no adapter info)";
        result.maxBufferSize = adapter.limits.maxBufferSize;
        result.maxStorageBufferBindingSize = adapter.limits.maxStorageBufferBindingSize;
      } else result.error = "requestAdapter() returned null";
    } catch (error) {
      result.error = error instanceof Error ? error.message : String(error);
    }
  }
  gpuInfo = result;
  return result;
}

async function hasLocal(dir: string): Promise<boolean> {
  try {
    const response = await fetch(asset(`models/${dir}/config.json`), { cache: "no-store" });
    if (!response.ok) return false;
    const type = response.headers.get("content-type") ?? "";
    return !type.includes("text/html");
  } catch {
    return false;
  }
}

function fastPlan(): Plan {
  return {
    tier: "fast",
    label: "Lite",
    localDir: "fallback",
    repo: REMOTE_REPOS.fallback,
    dtype: "int8",
    device: "wasm",
    threads: defaultThreads(),
    bytes: 137_000_000,
  };
}

/**
 * Smart = Qwen3-0.6B in non-thinking mode. It won a 10-prompt eval against Qwen2.5-0.5B,
 * SmolLM2-360M, Granite-4.0-350M and SmolLM2-135M (2026-11-28).
 * Middle = SmolLM2-360M q4 on multi-threaded WASM (LFM2-350M is test-only, see chooser.ts).
 */
function planFor(c: Candidate): Plan {
  const info = MODELS[c.model];
  if (c.model === "smollm2-135m" && c.device === "wasm") return fastPlan();
  return {
    tier: info.tier === "fast" ? "fast" : "smart",
    label: info.label,
    localDir: info.tier === "smart" ? "smart" : `x-${c.model}`,
    repo: info.repo,
    dtype: c.dtype,
    device: c.device,
    threads: defaultThreads(),
    bytes: info.bytes[c.dtype] ?? info.bytes[info.wasmDtype],
    externalData: info.externalData,
  };
}

const MIN_SMART_TPS = 3;
const BENCH_KEY = "shadow-bench";

/* ---------- worker plumbing ---------- */
type WorkerMsg =
  | { type: "progress"; loaded: number; total: number; file?: string }
  | { type: "warming" }
  | { type: "ready"; warmTps: number | null; threads?: number; device?: string }
  | { type: "net"; url: string }
  | { type: "chunk"; id: number; chunk: string }
  | { type: "token"; id: number; tokens: number; ms: number }
  | { type: "done"; id: number; text: string; tokens: number; ms: number }
  | { type: "error"; stage: "load" | "generate"; id?: number; message: string };

type Bus = Set<(msg: WorkerMsg) => void>;
const workerListeners: Bus = new Set();

function killWorker() {
  worker?.terminate();
  worker = null;
  current = null;
}

function makeWorker(bus: Bus): Worker {
  const next = new Worker(new URL("./llm.worker.ts", import.meta.url), { type: "module" });
  next.onmessage = (event: MessageEvent<WorkerMsg>) => {
    const msg = event.data;
    if (msg.type === "net") {
      window.shadowNet?.noteModelDownload?.(msg.url);
      return;
    }
    for (const listener of bus) listener(msg);
  };
  next.onerror = (event) => {
    event.preventDefault();
    for (const listener of bus) listener({ type: "error", stage: "load", message: event.message || "The model worker crashed." });
  };
  return next;
}

/** Loads a plan on a worker and resolves with the warm-up speed (tokens per second). */
function loadOnWorker(
  w: Worker,
  bus: Bus,
  plan: Plan,
  local: boolean,
  warmup: boolean,
  onProgress: (loaded: number, total: number) => void,
  onWarm: () => void,
): Promise<number | null> {
  const stem = `${location.origin}${asset("ort/ort-wasm-simd-threaded.asyncify")}`;
  return new Promise<number | null>((resolve, reject) => {
    let stallTimer = 0;
    const arm = () => {
      window.clearTimeout(stallTimer);
      stallTimer = window.setTimeout(() => finish(new Error("Loading stalled.")), LOAD_STALL_MS);
    };
    const finish = (error: Error | null, tps: number | null = null) => {
      window.clearTimeout(stallTimer);
      document.removeEventListener("visibilitychange", onVisible);
      bus.delete(listener);
      if (error) reject(error);
      else resolve(tps);
    };
    // Hidden tabs get throttled; do not count that time as a stall.
    const onVisible = () => {
      if (document.visibilityState === "visible") arm();
      else window.clearTimeout(stallTimer);
    };
    const listener = (msg: WorkerMsg) => {
      if (msg.type === "progress") {
        if (document.visibilityState === "visible") arm();
        onProgress(msg.loaded, msg.total);
      } else if (msg.type === "warming") {
        arm();
        onWarm();
      } else if (msg.type === "ready") {
        emit({ threadsInUse: msg.device === "webgpu" ? null : (msg.threads ?? null) });
        finish(null, msg.warmTps);
      } else if (msg.type === "error" && msg.stage === "load") {
        finish(new Error(msg.message));
      }
    };
    bus.add(listener);
    document.addEventListener("visibilitychange", onVisible);
    arm();
    w.postMessage({
      type: "load",
      model: local ? plan.localDir : plan.repo,
      local,
      localModelPath: asset("models/"),
      dtype: plan.dtype,
      device: plan.device,
      threads: plan.threads,
      wasmMjs: `${stem}.mjs`,
      wasmBin: `${stem}.wasm`,
      warmup,
      externalData: Boolean(plan.externalData),
    });
  });
}

function readyDetail(plan: Plan): string {
  return plan.device === "webgpu" ? "Running on this device's GPU" : "Running on this device";
}

async function loadPlan(plan: Plan, warmup = true): Promise<number | null> {
  const local = await hasLocal(plan.localDir);
  const remote = !local && pagesLoadsFromHuggingFace();
  killWorker();
  const w = makeWorker(workerListeners);
  worker = w;
  emit({
    phase: "loading",
    label: plan.label,
    tier: plan.tier,
    backend: plan.device === "webgpu" ? "WebGPU" : "WASM",
    detail: remote ? `Downloading ${plan.label}` : `Starting ${plan.label}`,
    progress: null,
    loadedBytes: null,
    totalBytes: null,
    downloading: remote,
    error: null,
  });
  const tps = await loadOnWorker(
    w,
    workerListeners,
    plan,
    local,
    warmup,
    (loaded, total) =>
      emit({
        loadedBytes: loaded,
        totalBytes: total,
        progress: total > 0 ? Math.min(100, (loaded / total) * 100) : null,
        detail: remote ? `Downloading ${plan.label}` : `Loading ${plan.label}`,
      }),
    () => emit({ detail: "Almost ready", progress: 100, downloading: false }),
  );
  current = plan;
  emit({
    phase: "ready",
    label: plan.label,
    tier: plan.tier,
    backend: plan.device === "webgpu" ? "WebGPU" : "WASM",
    repo: plan.repo,
    dtype: plan.dtype,
    detail: readyDetail(plan),
    progress: 100,
    downloading: false,
    error: null,
  });
  return tps;
}

/** Test hooks for the automated test suite; inert unless localStorage "shadow-debug" is set. */
function debugFlags(): { liteTps?: number; failSmart?: boolean; stallOnce?: boolean } {
  try {
    return JSON.parse(localStorage.getItem("shadow-debug") || "{}");
  } catch {
    return {};
  }
}

function clearDebugFlag(name: "stallOnce") {
  try {
    const flags = debugFlags();
    delete flags[name];
    localStorage.setItem("shadow-debug", JSON.stringify(flags));
  } catch {
    /* ignore */
  }
}

/* ---------- storage ---------- */
async function freeBytes(): Promise<number | null> {
  try {
    const estimate = await navigator.storage?.estimate?.();
    if (!estimate || estimate.quota == null) return null;
    return estimate.quota - (estimate.usage ?? 0);
  } catch {
    return null;
  }
}

async function isCached(plan: Plan): Promise<boolean> {
  try {
    const cache = await caches.open("transformers-cache");
    const keys = await cache.keys();
    return keys.some((key) => key.url.includes(plan.repo) && key.url.includes(".onnx"));
  } catch {
    return false;
  }
}

/* ---------- background upgrade to Smart ---------- */
let upgradeWorker: Worker | null = null;
let upgradeSeq = 0;

function cancelUpgrade() {
  upgradeSeq += 1;
  upgradeWorker?.terminate();
  upgradeWorker = null;
  if (status.upgrade) emit({ upgrade: null });
}

type Outcome = "ok" | "slow" | "fail" | "cancel" | "nospace";

async function upgradeToSmart(target: Plan, minTps = MIN_SMART_TPS): Promise<{ outcome: Outcome; tps: number | null }> {
  let plan = target;
  const seq = ++upgradeSeq;
  const local = await hasLocal(plan.localDir);
  const cached = local || (await isCached(plan));
  if (!cached) {
    const free = await freeBytes();
    if (free != null && free < plan.bytes * 1.15) {
      emit({ note: "This device doesn't have enough free storage for Smart, so Shadow is using Lite." });
      return { outcome: "nospace", tps: null };
    }
  }
  const bus: Bus = new Set();
  const w = makeWorker(bus);
  upgradeWorker = w;
  if (debugFlags().failSmart) plan = { ...plan, repo: "onnx-community/does-not-exist-shadow-test" };
  emit({ upgrade: { label: plan.label, loaded: 0, total: plan.bytes } });
  let tps: number | null;
  try {
    tps = await loadOnWorker(
      w,
      bus,
      plan,
      local,
      true,
      (loaded, total) => {
        if (seq === upgradeSeq) emit({ upgrade: { label: plan.label, loaded, total: Math.max(total, loaded) } });
      },
      () => undefined,
    );
  } catch (error) {
    if (seq !== upgradeSeq) return { outcome: "cancel", tps: null };
    console.warn(`Shadow: ${plan.label} (${plan.device} ${plan.dtype}) did not load`, error);
    w.terminate();
    upgradeWorker = null;
    emit({ upgrade: null, lastError: `${plan.label} ${plan.device} ${plan.dtype}: ${error instanceof Error ? error.message : String(error)}` });
    return { outcome: "fail", tps: null };
  }
  if (seq !== upgradeSeq) {
    w.terminate();
    return { outcome: "cancel", tps };
  }
  console.info(`Shadow: benchmark ${plan.label} ${plan.device} ${plan.dtype} = ${tps == null ? "?" : tps.toFixed(1)} tok/s (need ${minTps})`);
  if (tps == null || tps < minTps) {
    w.terminate();
    upgradeWorker = null;
    emit({ upgrade: null });
    return { outcome: "slow", tps };
  }
  // Swap once no reply is running.
  while (busy) await new Promise((resolve) => setTimeout(resolve, 300));
  if (seq !== upgradeSeq) {
    w.terminate();
    return { outcome: "cancel", tps };
  }
  worker?.terminate();
  worker = w;
  upgradeWorker = null;
  // Route the new worker's messages to the shared bus used by replies.
  w.onmessage = (event: MessageEvent<WorkerMsg>) => {
    const msg = event.data;
    if (msg.type === "net") return;
    for (const listener of workerListeners) listener(msg);
  };
  current = plan;
  emit({
    phase: "ready",
    label: plan.label,
    tier: plan.tier,
    backend: plan.device === "webgpu" ? "WebGPU" : "WASM",
    repo: plan.repo,
    dtype: plan.dtype,
    detail: readyDetail(plan),
    upgrade: null,
    note: null,
    fallback: false,
    tokensPerSec: null,
    firstTokenMs: null,
  });
  return { outcome: "ok", tps };
}

function readBench(sig: string): { model: string; device: string; dtype: string } | null | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(BENCH_KEY) || "null");
    if (!saved || saved.sig !== sig) return undefined;
    return saved.pick;
  } catch {
    return undefined;
  }
}

function saveBench(sig: string, pick: Candidate | null, results: string[]) {
  try {
    localStorage.setItem(BENCH_KEY, JSON.stringify({ sig, pick: pick && { model: pick.model, device: pick.device, dtype: pick.dtype }, results, at: Date.now() }));
  } catch {
    /* private mode */
  }
}

/** ?force= / ?model=: load exactly this, no speed check, no fallback. Errors go to the screen and debug panel. */
async function runForced(c: Candidate): Promise<void> {
  const plan = planFor(c);
  const tag = `${c.model} ${c.device} ${c.dtype}`;
  emit({ forced: tag, repo: plan.repo, dtype: plan.dtype });
  console.info(`Shadow: forced ${tag} (threads ${plan.threads})`);
  const gpu = await probeGpu();
  if (c.device === "webgpu" && !gpu.adapter) {
    const message = `No WebGPU adapter${gpu.error ? `: ${gpu.error}` : gpu.present ? "" : " (navigator.gpu missing)"}`;
    emit({ phase: "error", error: `Forced ${tag} failed: ${message}`, lastError: message, detail: "The model did not load", progress: null, downloading: false });
    return;
  }
  try {
    await loadPlan(plan);
  } catch (error) {
    killWorker();
    const message = error instanceof Error ? error.message : String(error);
    emit({ phase: "error", error: `Forced ${tag} failed: ${message}`, lastError: message, detail: "The model did not load", progress: null, downloading: false });
  }
}

async function runLoad(): Promise<void> {
  try {
    await navigator.storage?.persist?.();
  } catch {
    /* optional */
  }
  cancelUpgrade();
  emit({ note: null });
  const gpu = await probeGpu();
  const forced = forcedCandidate(overrides, gpu.adapter ? gpu.f16 : null);
  if (forced) return runForced(forced);
  const choice = status.choice;
  const sig = deviceSignature({
    cores: navigator.hardwareConcurrency,
    memory: (navigator as Navigator & { deviceMemory?: number }).deviceMemory,
    gpu: gpu.adapter ? gpu.info : "",
    f16: gpu.f16,
    isolated: Boolean(globalThis.crossOriginIsolated),
  });
  const saved = choice === "smart" ? readBench(sig) : undefined;
  // A benchmarked GPU pick that is already downloaded starts directly.
  if (saved && saved.device === "webgpu" && sessionStorage.getItem("shadow-skip-webgpu") !== "1") {
    const plan = planFor({ ...(saved as Candidate), minTps: 0 });
    if (await isCached(plan)) {
      try {
        await loadPlan(plan);
        return;
      } catch (error) {
        console.warn("Shadow: cached GPU model failed, using Lite", error);
        emit({ lastError: error instanceof Error ? error.message : String(error) });
        killWorker();
        sessionStorage.setItem("shadow-skip-webgpu", "1");
      }
    }
  }
  // Lite first: small, quick, and it measures how fast this device is.
  const lite = fastPlan();
  let liteTps: number | null = null;
  try {
    liteTps = await loadPlan(lite);
  } catch (error) {
    killWorker();
    if (lite.threads > 1) {
      console.info("Shadow: WASM falling back to 1 thread because Lite failed to load multi-threaded", error);
      liteTps = await loadPlan({ ...lite, threads: 1 });
    } else throw error;
  }
  if (choice !== "smart") return;
  const flagTps = Number(debugFlags().liteTps || 0);
  if (flagTps > 0) liteTps = flagTps;
  if (saved !== undefined && !debugFlags().liteTps) {
    if (saved == null) {
      emit({ note: "Running Lite for best speed on this device." });
      return;
    }
    const target = { ...(saved as Candidate), minTps: 0 };
    if (target.device === "webgpu" && sessionStorage.getItem("shadow-skip-webgpu") === "1") return;
    const { outcome } = await upgradeToSmart(planFor(target), MIN_SMART_TPS);
    if (outcome === "fail") emit({ note: "The faster model isn't available right now, so Shadow is using Lite." });
    return;
  }
  // First run on this device: benchmark each option once, best first, and remember the winner.
  const candidates = upgradeCandidates({
    gpu: gpu.adapter,
    f16: gpu.f16,
    threads: lite.threads,
    liteTps,
    skipGpu: sessionStorage.getItem("shadow-skip-webgpu") === "1",
  });
  const measured: (number | null)[] = [];
  const results: string[] = [`lite ${liteTps == null ? "?" : liteTps.toFixed(1)}`];
  for (const c of candidates) {
    if (c.onlyIfPrevFailed && measured.length > 0 && measured[measured.length - 1] !== null) {
      measured.push(null);
      continue;
    }
    const { outcome, tps } = await upgradeToSmart(planFor(c), c.minTps);
    if (outcome === "cancel" || outcome === "nospace") return;
    measured.push(outcome === "fail" ? null : tps);
    results.push(`${c.model} ${c.device} ${c.dtype} ${outcome} ${tps == null ? "?" : tps.toFixed(1)}`);
    if (outcome === "ok") break;
  }
  const pick = pickFromBenchmarks(candidates.slice(0, measured.length), measured);
  saveBench(sig, pick, results);
  if (!pick) emit({ note: "Running Lite for best speed on this device." });
}

function friendlyLoadError(message: string): string {
  if (/not found locally|Could not locate file|404|Failed to fetch|NetworkError|network/i.test(message)) {
    return "The model could not be downloaded. Check your connection and tap Retry. Files already downloaded are kept.";
  }
  if (/quota|storage/i.test(message)) return "This device is out of storage for the model. Free some space and tap Retry.";
  return "The model couldn't start. Tap Retry.";
}

export function friendlyReplyError(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (/photo|image|mmproj|multimodal|vision/i.test(message)) {
    return "Couldn't read that photo — try another.";
  }
  if (/^unavailable$/.test(message)) {
    return "Shadow couldn't start right now. Try again in a few minutes.";
  }
  if (/^waking$|cloud is not connected|cloud asleep/i.test(message)) {
    return "Shadow is waking up — one moment. Try again shortly.";
  }
  if (/too long|no first token|stalled|StuckError|Cloud stream stalled/i.test(message) || (error && error.constructor && error.constructor.name === "StuckError")) {
    return "The reply took too long. Tap Try again.";
  }
  if (/not ready/i.test(message)) return "Shadow isn't ready yet.";
  if (/still answering/i.test(message)) return "Shadow is still answering.";
  if (/Cloud unreachable|Cloud error|Cloud is not/i.test(message)) {
    return "Shadow couldn't send that just now. Tap Try again.";
  }
  return "The reply didn't finish. Tap Try again.";
}

export function startModel(): Promise<void> {
  if (status.cloud === "off" && status.mode === "cloud") void refreshCloud();
  if (!localMode()) {
    if (status.phase !== "ready" || status.downloading) {
      emit({ phase: "ready", label: "Shadow", detail: "", backend: "", downloading: false, error: null, progress: null, loadedBytes: null, totalBytes: null });
    }
    return Promise.resolve();
  }
  if (!loadPromise) {
    loadPromise = runLoad().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "The model failed to load.";
      emit({ phase: "error", error: friendlyLoadError(message), detail: "The model did not load", progress: null, downloading: false });
    });
  }
  return loadPromise;
}

export function retryModel(): void {
  if (status.phase === "loading" && loadPromise) return;
  loadPromise = null;
  cancelUpgrade();
  killWorker();
  void startModel();
}

export function setModelChoice(choice: ModelChoice): void {
  try {
    localStorage.setItem(CHOICE_KEY, choice);
  } catch {
    /* private mode */
  }
  sessionStorage.removeItem("shadow-skip-webgpu");
  activeGen?.cancel();
  emit({ choice });
  loadPromise = null;
  cancelUpgrade();
  killWorker();
  void startModel();
}

export function cancelGeneration(): void {
  activeGen?.cancel();
}

/* ---------- prompt ---------- */
/** Short history keeps the prompt small: on a phone CPU every extra token adds to the wait for the first word. */
const MAX_TURNS = 4;
const MAX_HISTORY_REPLY_CHARS = 400;

export function messageForModel(message: ChatMessage): string {
  const file = message.attachment;
  if (file?.kind === "image") {
    // Local (on-device) models cannot see pictures. The cloud path uses cloudHistory instead.
    const text = message.content.trim() || "What is in this picture?";
    return `${text}\n\n(The user attached a picture named "${file.name}". You cannot see pictures, so say that briefly and offer to help if they describe it.)`;
  }
  if (!file || file.kind !== "text" || !file.text) return message.content;
  const question = message.content || "Summarise this file in a few sentences.";
  return `Here is the text of the file "${file.name}":\n\n${file.text}\n\nUsing only that file, answer this: ${question}`;
}

export function promptMessages(messages: ChatMessage[]): { role: "system" | "user" | "assistant"; content: string }[] {
  const recent: { role: "user" | "assistant"; content: string }[] = [];
  let budget = CONTEXT_CHAR_BUDGET;
  for (let index = messages.length - 1; index >= 0 && recent.length < MAX_TURNS; index -= 1) {
    const message = messages[index];
    if (!message || (message.role !== "user" && message.role !== "assistant")) continue;
    let content = messageForModel(message).trim();
    // Older replies are context only; keep them short.
    if (message.role === "assistant" && recent.length > 0 && content.length > MAX_HISTORY_REPLY_CHARS) {
      content = `${content.slice(0, MAX_HISTORY_REPLY_CHARS)}…`;
    }
    if (!content) continue;
    if (content.length > budget && recent.length > 0) break;
    recent.push({ role: message.role, content: content.slice(0, Math.max(budget, 200)) });
    budget -= content.length;
  }
  while (recent.length > 0 && recent[recent.length - 1]?.role === "assistant") recent.pop();
  // A question about a freshly attached file is answered on its own; older turns only distract a small model.
  const last = messages[messages.length - 1];
  if (last?.role === "user" && last.attachment?.kind === "text" && recent.length > 1) recent.splice(1);
  recent.reverse();
  return [{ role: "system", content: PERSONA_PROMPT }, ...recent];
}

/* ---------- generation with watchdog ---------- */
type GenResult = { text: string; tokens: number; tokensPerSec: number; receipt?: Receipt };

class StuckError extends Error {}

function runGeneration(
  prompt: { role: string; content: string }[],
  onText: (chunk: string) => void,
): Promise<GenResult> {
  const w = worker;
  if (!w) return Promise.reject(new Error("The model is not ready yet."));
  const id = ++genSeq;
  const promptChars = prompt.reduce((sum, item) => sum + item.content.length, 0);
  // Long prompts (files) take longer to read before the first word.
  const firstTokenBudget = FIRST_TOKEN_MS + Math.min(60_000, promptChars * 12) * (current?.tier === "smart" && current.device === "wasm" ? 2 : 1);
  return new Promise<GenResult>((resolve, reject) => {
    let text = "";
    let tokens = 0;
    let firstAt: number | null = null;
    const started = performance.now();
    let timer = window.setTimeout(() => fail(new StuckError("no first token")), firstTokenBudget);
    let cancelled = false;
    const done = () => {
      window.clearTimeout(timer);
      workerListeners.delete(listener);
      if (activeGen?.id === id) activeGen = null;
    };
    const fail = (error: Error) => {
      done();
      reject(error);
    };
    const finishOk = () => {
      done();
      const seconds = Math.max((performance.now() - (firstAt ?? started)) / 1000, 0.001);
      const tokensPerSec = tokens > 1 ? (tokens - 1) / seconds : tokens / seconds;
      emit({ tokensPerSec, lastTokens: tokens || null });
      resolve({ text: text.trim(), tokens, tokensPerSec });
    };
    const listener = (msg: WorkerMsg) => {
      if ("id" in msg && msg.id !== id) return;
      if (msg.type === "chunk") {
        text += msg.chunk;
        onText(msg.chunk);
      } else if (msg.type === "token") {
        tokens = msg.tokens;
        if (firstAt == null) {
          firstAt = performance.now();
          emit({ firstTokenMs: Math.round(firstAt - started) });
        } else if (tokens % 3 === 0) {
          const seconds = (performance.now() - firstAt) / 1000;
          if (seconds > 0.2) emit({ tokensPerSec: (tokens - 1) / seconds, lastTokens: tokens });
        }
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          // Mid-reply stall: keep what we have.
          killWorker();
          if (text.trim()) finishOk();
          else fail(new StuckError("stalled"));
        }, STALL_MS);
      } else if (msg.type === "done") {
        finishOk();
      } else if (msg.type === "error") {
        if (cancelled) finishOk();
        else fail(new Error(msg.message));
      }
    };
    workerListeners.add(listener);
    activeGen = {
      id,
      cancel: () => {
        if (cancelled) return;
        cancelled = true;
        w.postMessage({ type: "interrupt" });
        window.clearTimeout(timer);
        // If the worker does not stop within 3 s, drop it and reload in the background.
        timer = window.setTimeout(() => {
          killWorker();
          finishOk();
        }, 3000);
      },
    };
    const smart = current?.tier === "smart";
    // Greedy decoding: in the eval, sampling (even at 0.4) made both models drift into "I don't know" loops.
    const stall = Boolean(debugFlags().stallOnce);
    if (stall) clearDebugFlag("stallOnce");
    w.postMessage({ type: "generate", id, messages: prompt, maxNewTokens: smart ? MAX_NEW_TOKENS : 160, sample: false, temperature: 0.4, debugStall: stall });
  });
}

async function ensureWorker(): Promise<void> {
  if (worker && current && status.phase === "ready") return;
  loadPromise = null;
  await startModel();
  if (!worker || status.phase !== "ready") throw new Error(status.error || "The model is not ready yet.");
}

/**
 * Questions about Shadow itself get a fixed, true answer. Small models will happily claim
 * they "send data" or invent a backstory, which is the one thing a privacy demo cannot get wrong.
 */
const NUMBER_WORDS: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100 };

function fmt(n: number): string {
  return Number.isInteger(n) ? n.toLocaleString("en-US") : String(Math.round(n * 1e6) / 1e6);
}

/** Exact answers for simple arithmetic and percentages; small models get these wrong. */
export function calculatorAnswer(text: string): string | null {
  let q = text.toLowerCase().replace(/,(?=\d{3})/g, "").replace(/[?!]+$/g, "").trim();
  if (q.length > 80) return null;
  q = q.replace(/\b(what's|what is|whats|calculate|compute|how much is|tell me|solve)\b/g, " ").replace(/\s+/g, " ").trim();
  q = q.replace(/\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|hundred)\b/g, (w) => String(NUMBER_WORDS[w]));
  const num = "(-?\\d+(?:\\.\\d+)?)";
  let m = q.match(new RegExp(`^${num}\\s*%\\s*of\\s*${num}$`));
  if (m) return `${fmt((Number(m[1]) / 100) * Number(m[2]))}`;
  m = q.match(new RegExp(`^${num}\\s*percent of\\s*${num}$`));
  if (m) return `${fmt((Number(m[1]) / 100) * Number(m[2]))}`;
  m = q.match(new RegExp(`^${num}\\s*(\\+|-|x|\\*|×|/|÷|plus|minus|times|multiplied by|divided by|over)\\s*${num}$`));
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[3]);
  const op = m[2];
  let r: number;
  if (op === "+" || op === "plus") r = a + b;
  else if (op === "-" || op === "minus") r = a - b;
  else if (op === "/" || op === "÷" || op === "divided by" || op === "over") {
    if (b === 0) return "Division by zero isn't defined.";
    r = a / b;
  } else r = a * b;
  return fmt(r);
}

/** Fixed replies for greetings and thanks. */
export function smallTalkAnswer(text: string): string | null {
  const q = text.toLowerCase().replace(/[^a-z' ]+/g, " ").replace(/\s+/g, " ").trim();
  if (/^(hi|hey|hello|hiya|yo|sup|good (morning|afternoon|evening)|hey there|hi there|hello there)( shadow)?$/.test(q)) return "Hi! How can I help?";
  if (/^(thanks|thank you|thx|ty|thanks a lot|thank you so much|cheers|appreciate it)( shadow)?$/.test(q)) return "You're welcome!";
  if (/^(bye|goodbye|good night|goodnight|see you|see ya|cya)( shadow)?$/.test(q)) return "Bye! I'm here whenever you need me.";
  return null;
}

export function aboutShadowAnswer(text: string): string | null {
  const q = text.toLowerCase().replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();
  if (q.length > 120) return null;
  const asksAboutApp = /^(do|does|did|will|would|can|could|is|are)\b/.test(q) && /\b(you|it|this|this app|shadow)\b/.test(q);
  const privacy =
    asksAboutApp &&
    (/\b(send|sends|share|shares|upload|uploads|leak|leaks|track|tracks|sell|sells|spy|collect|collects|store|stores|save|saves)\b.*\b(my|our) (data|messages?|chats?|info|information|conversations?)\b/.test(q) ||
      /\b(send|share|upload|connect|go)\b.*\b(to|over|on) the (internet|cloud|web|server|servers)\b/.test(q) ||
      /\b(private|secure|offline|online)\b\s*$/.test(q) ||
      /\b(need|use|require)s? (the )?(internet|wifi|wi fi|a connection|a server)\b/.test(q));
  if (privacy) {
    return "Your messages are encrypted and not stored. The seal at the top shows what's sent, and it's only encrypted data.";
  }
  if (/^((who|what) are you|what is shadow|are you (an? )?(ai|bot|robot|human|real|chatgpt))$/.test(q)) {
    return "I'm Shadow, a private AI assistant. Your messages are encrypted and not stored.";
  }
  return null;
}

export type CloudContent =
  | string
  | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }>;

function contentSize(content: CloudContent): number {
  if (typeof content === "string") return content.length;
  return content.reduce((n, part) => n + (part.type === "text" ? part.text.length : part.image_url.url.length), 0);
}

/** Last turns for the cloud model: strictly alternating user/assistant, starting with a user turn (Mistral's template requires it). */
export function cloudHistory(messages: ChatMessage[], max = 16): { role: "user" | "assistant"; content: CloudContent }[] {
  const out: { role: "user" | "assistant"; content: CloudContent }[] = [];
  let lastPicture = -1;
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].role === "user" && imageDataUrl(messages[i].attachment)) lastPicture = i;
  }
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const picture = i === lastPicture ? imageDataUrl(m.attachment) : null;
    const text = picture
      ? (m.content.trim() || "What is in this picture?")
      : m.role === "user" && m.attachment?.kind === "image"
        ? `${m.content.trim() || "What is in this picture?"} (Earlier they attached a photo named "${m.attachment.name}".)`
        : messageForModel(m).trim();
    if (!text && !picture) continue;
    const content: CloudContent = picture
      ? [
          { type: "text", text },
          { type: "image_url", image_url: { url: picture } },
        ]
      : text;
    const last = out[out.length - 1];
    if (last && last.role === m.role && typeof last.content === "string" && typeof content === "string") {
      last.content += `\n\n${content}`;
    } else {
      out.push({ role: m.role, content });
    }
  }
  let tail = out.slice(-max);
  // Stay well inside the server's context; images are already compressed on the device.
  while (tail.length > 1 && tail.reduce((n, m) => n + contentSize(m.content), 0) > 1_800_000) tail = tail.slice(1);
  while (tail.length && tail[0].role !== "user") tail = tail.slice(1);
  return tail;
}

export async function generateReply(
  messages: ChatMessage[],
  onText: (chunk: string) => void,
  onReset?: () => void,
): Promise<GenResult> {
  if (busy) throw new Error("Shadow is still answering.");
  if (status.mode === "cloud") {
    if (status.cloud !== "online") {
      emit({ cloud: status.cloud === "waking" ? "waking" : "checking", note: null });
      const wakeCtl = new AbortController();
      const wakeId = ++genSeq;
      activeGen = { id: wakeId, cancel: () => wakeCtl.abort() };
      let started = false;
      busyWaking = true;
      let woke = false;
      try {
        // Joins a wake already started by opening the page, so the message is answered when ready.
        woke = await ensureAwake((tick) => {
          if (tick.state === "waking" && status.cloud !== "waking") emit({ cloud: "waking" });
          if (tick.state === "waking") started = true;
        }, wakeCtl.signal);
      } finally {
        busyWaking = false;
      }
      if (activeGen?.id === wakeId) activeGen = null;
      if (wakeCtl.signal.aborted) {
        // Stopped waiting; the wake itself carries on, so still report how it ends.
        void wakeInFlight()?.then((ok) => {
          if (status.mode === "cloud" && status.cloud === "waking" && !busyWaking) emit({ cloud: ok ? "online" : "unavailable" });
        });
        return { text: "", tokens: 0, tokensPerSec: 0 };
      }
      const failedWake = !woke && (started || status.cloud === "waking") && hasWakeEndpoint();
      emit({ cloud: woke ? "online" : failedWake ? "unavailable" : "asleep" });
      if (!woke && !localMode()) throw new Error(failedWake ? "unavailable" : "waking");
    }
    if (status.cloud === "online") {
      busy = true;
      const ctl = new AbortController();
      const id = ++genSeq;
      activeGen = { id, cancel: () => ctl.abort() };
      const started = performance.now();
      let firstAt: number | null = null;
      let streamed = "";
      try {
        const prompt = [{ role: "system", content: CLOUD_PROMPT }, ...cloudHistory(messages)];
        const result = await cloudReply(
          prompt,
          (chunk) => {
            if (firstAt == null) {
              firstAt = performance.now();
              emit({ firstTokenMs: Math.round(firstAt - started) });
            }
            streamed += chunk;
            onText(chunk);
          },
          ctl.signal,
        );
        const seconds = Math.max((performance.now() - (firstAt ?? started)) / 1000, 0.001);
        const tokensPerSec = result.tokens > 1 ? (result.tokens - 1) / seconds : 0;
        emit({ tokensPerSec, lastTokens: result.tokens || null, note: null });
        return { text: result.text, tokens: result.tokens, tokensPerSec, receipt: result.receipt };
      } catch (error) {
        if (ctl.signal.aborted) return { text: streamed, tokens: 0, tokensPerSec: 0 };
        // Keep a half-finished reply rather than starting over.
        if (error instanceof CloudError && error.partial && streamed.trim()) return { text: streamed, tokens: 0, tokensPerSec: 0 };
        const detail = error instanceof Error ? error.message : String(error);
        console.info("Shadow: encrypted reply unavailable", detail);
        const hasImage = messages.some((message) => message.attachment?.kind === "image");
        const stillUp = await checkCloud();
        if (!stillUp) {
          emit({ cloud: "asleep" });
          if (!localMode()) throw new Error("waking");
        }
        if (hasImage) throw new Error("Couldn't read that photo — try another.");
        if (!localMode()) throw error instanceof Error ? error : new Error(detail);
        onReset?.();
        void refreshCloud();
      } finally {
        busy = false;
        if (activeGen?.id === id) activeGen = null;
      }
    }
  }
  const lastUser = messages[messages.length - 1];
  const fixed =
    lastUser?.role === "user" && !lastUser.attachment
      ? (aboutShadowAnswer(lastUser.content) ?? smallTalkAnswer(lastUser.content) ?? calculatorAnswer(lastUser.content))
      : null;
  if (fixed) {
    onText(fixed);
    return { text: fixed, tokens: 0, tokensPerSec: status.tokensPerSec ?? 0 };
  }
  busy = true;
  try {
    await ensureWorker();
    const prompt = promptMessages(messages);
    try {
      return await runGeneration(prompt, onText);
    } catch (error) {
      const plan = current;
      if (!plan) throw error;
      if (status.forced) {
        const message = error instanceof Error ? error.message : String(error);
        killWorker();
        loadPromise = null;
        emit({ phase: "error", error: `Forced ${status.forced} reply failed: ${message}`, lastError: message, progress: null });
        throw error;
      }
      const stuck = error instanceof StuckError;
      console.warn("Shadow: reply failed, recovering", error);
      killWorker();
      let next: Plan;
      if (plan.device === "webgpu") {
        sessionStorage.setItem("shadow-skip-webgpu", "1");
        next = fastPlan();
      } else if (stuck && plan.threads > 1) {
        console.info(`Shadow: WASM falling back to 1 thread because a reply stalled on ${plan.threads} threads`);
        next = { ...plan, threads: 1 };
      } else if (plan.tier === "smart") {
        next = fastPlan();
      } else {
        if (plan.threads > 1) console.info("Shadow: WASM falling back to 1 thread because a reply failed", error);
        next = { ...plan, threads: 1 };
      }
      emit({ phase: "loading", detail: "Restarting the model…", fallback: next.tier !== plan.tier });
      try {
        await loadPlan(next, false);
        loadPromise = Promise.resolve();
      } catch (reloadError) {
        loadPromise = null;
        emit({ phase: "error", error: "The model stopped working. Tap Retry.", progress: null });
        throw reloadError;
      }
      onReset?.();
      try {
        return await runGeneration(prompt, onText);
      } catch (second) {
        killWorker();
        loadPromise = null;
        emit({ phase: "error", error: "Shadow couldn't answer just now. Tap Retry.", progress: null });
        throw second instanceof StuckError ? new Error("The reply took too long. Tap Try again.") : second;
      }
    }
  } finally {
    busy = false;
  }
}
