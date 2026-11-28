import {
  InterruptableStoppingCriteria,
  TextStreamer,
  env,
  pipeline,
  type DataType,
  type TextGenerationPipeline,
} from "@huggingface/transformers";
import {
  ACTIVE_MODEL,
  CONTEXT_CHAR_BUDGET,
  MAX_NEW_TOKENS,
  MODEL_DEFAULTS,
  REMOTE_REPOS,
  pagesLoadsFromHuggingFace,
  type ModelDevice,
  type ModelId,
  type ModelSpec,
} from "../config";
import { PERSONA_PROMPT } from "../persona";
import type { ChatMessage } from "../types";

export type ModelStatus = {
  phase: "loading" | "ready" | "error";
  label: string;
  backend: "WebGPU" | "WASM" | "";
  detail: string;
  progress: number | null;
  error: string | null;
  fallback: boolean;
  tokensPerSec: number | null;
  lastTokens: number | null;
};

type ProgressEvent = {
  status?: string;
  file?: string;
  progress?: number;
  loaded?: number;
  total?: number;
};

const listeners = new Set<(status: ModelStatus) => void>();

let status: ModelStatus = {
  phase: "loading",
  label: MODEL_DEFAULTS[ACTIVE_MODEL].label,
  backend: "",
  detail: "Preparing the on-device model",
  progress: null,
  error: null,
  fallback: false,
  tokensPerSec: null,
  lastTokens: null,
};

let loadPromise: Promise<void> | null = null;
let generator: TextGenerationPipeline | null = null;
let activeDevice: ModelDevice | null = null;
let stopNow: InterruptableStoppingCriteria | null = null;

function emit(patch: Partial<ModelStatus>) {
  status = { ...status, ...patch };
  for (const listener of listeners) listener(status);
}

export function getModelStatus(): ModelStatus {
  return status;
}

export function subscribeModel(listener: (next: ModelStatus) => void): () => void {
  listeners.add(listener);
  listener(status);
  return () => listeners.delete(listener);
}

export function startModel(): Promise<void> {
  if (!loadPromise) {
    loadPromise = runLoad().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "The model failed to load.";
      emit({ phase: "error", error: friendlyLoadError(message), detail: "The model did not load", progress: null });
    });
  }
  return loadPromise;
}

export function retryModel(): void {
  if (status.phase === "loading") return;
  loadPromise = null;
  void disposeGenerator().finally(() => startModel());
}

export function cancelGeneration(): void {
  stopNow?.interrupt();
}

async function disposeGenerator(): Promise<void> {
  const current = generator;
  generator = null;
  activeDevice = null;
  if (!current) return;
  try {
    await current.dispose();
  } catch {
    /* already released */
  }
}

function asset(path: string): string {
  return `${import.meta.env.BASE_URL}${path.replace(/^\//, "")}`;
}

function configureRuntime(_device: ModelDevice, remote: boolean): void {
  env.allowRemoteModels = remote;
  env.allowLocalModels = true;
  env.localModelPath = asset("models/");
  env.useBrowserCache = remote;
  env.useFS = false;
  env.useFSCache = false;
  env.useWasmCache = false;

  const wasm = env.backends.onnx.wasm;
  if (!wasm) return;
  const threads = globalThis.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
  wasm.numThreads = threads;
  wasm.proxy = false;
  // onnxruntime-web 1.31 dropped WebGPU from the "jsep" build (no webgpuInit). The asyncify build serves both WebGPU and WASM.
  const build = "asyncify";
  const stem = `${location.origin}${asset(`ort/ort-wasm-simd-threaded.${build}`)}`;
  wasm.wasmPaths = {
    mjs: `${stem}.mjs`,
    wasm: `${stem}.wasm`,
  };
}

/**
 * Phones are the demo device and WebGPU on them is the least predictable path (driver bugs,
 * f16 gaps, memory limits). They load the small WASM model unless the URL has ?webgpu=1.
 */
function preferWasm(): boolean {
  const params = new URLSearchParams(location.search);
  if (params.get("webgpu") === "1") return false;
  if (params.get("webgpu") === "0") return true;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

async function hasWebGPU(needsF16: boolean): Promise<boolean> {
  if (preferWasm()) return false;
  if (!("gpu" in navigator) || !navigator.gpu) return false;
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (adapter == null) return false;
    // The q4f16 weights need the shader-f16 feature. Without it the first token fails, so use the WASM model instead.
    return !needsF16 || adapter.features.has("shader-f16");
  } catch {
    return false;
  }
}

async function resolveSpec(id: ModelId): Promise<ModelSpec> {
  const fallback = MODEL_DEFAULTS[id];
  try {
    const response = await fetch(asset(`models/${id}/shadow.json`), { cache: "no-store" });
    if (!response.ok) return fallback;
    const json = (await response.json()) as Partial<ModelSpec>;
    return {
      ...fallback,
      ...json,
      id,
      device: json.device === "wasm" || json.device === "webgpu" ? json.device : fallback.device,
    };
  } catch {
    return fallback;
  }
}

function onProgress(event: ProgressEvent): void {
  if (event.status === "progress" && typeof event.progress === "number") {
    const file = event.file?.split("/").pop() ?? "weights";
    emit({
      phase: "loading",
      progress: Math.max(0, Math.min(100, event.progress)),
      detail: `Loading ${file}`,
    });
  } else if (event.status === "initiate" && event.file) {
    emit({ detail: `Reading ${event.file.split("/").pop()}` });
  }
}

async function hasLocalWeights(id: ModelId): Promise<boolean> {
  try {
    const response = await fetch(asset(`models/${id}/config.json`), { cache: "no-store" });
    return response.ok;
  } catch {
    return false;
  }
}

async function loadSpec(spec: ModelSpec, device: ModelDevice, remoteId: string | null): Promise<void> {
  const remote = remoteId != null;
  configureRuntime(device, remote);
  await disposeGenerator();
  const created = await pipeline("text-generation", remote ? remoteId : spec.id, {
    dtype: spec.dtype as DataType,
    device,
    local_files_only: !remote,
    progress_callback: onProgress,
  });
  generator = created;
  activeDevice = device;
  const threadNote = device === "wasm" && !globalThis.crossOriginIsolated ? ", one thread" : "";
  const sourceNote = remote ? " Cached in this browser after the Hugging Face download." : "";
  emit({
    phase: "ready",
    label: spec.label,
    backend: device === "webgpu" ? "WebGPU" : "WASM",
    fallback: spec.id === "fallback",
    detail: `${device === "webgpu" ? "Running on WebGPU" : `Running on WASM${threadNote}`}.${sourceNote}`,
    progress: 100,
    error: null,
  });
}

async function runLoad(): Promise<void> {
  emit({
    phase: "loading",
    label: MODEL_DEFAULTS[ACTIVE_MODEL].label,
    backend: "",
    detail: "Checking this browser",
    progress: null,
    error: null,
    fallback: false,
  });

  const primary = await resolveSpec(ACTIVE_MODEL);
  const primaryRemote = (await hasLocalWeights(primary.id)) ? null : remoteIdFor(primary);
  const skipWebgpu = sessionStorage.getItem("shadow-skip-webgpu") === "1";
  const webgpu = !skipWebgpu && primary.device === "webgpu" && (await hasWebGPU(primary.dtype.includes("f16")));
  if (webgpu) {
    try {
      emit({
        label: primary.label,
        detail: primaryRemote ? "Downloading the model from Hugging Face" : "Starting WebGPU",
      });
      await loadSpec(primary, "webgpu", primaryRemote);
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : "WebGPU failed";
      console.warn("WebGPU model failed, loading the WASM model instead", message);
      sessionStorage.setItem("shadow-skip-webgpu", "1");
      emit({ detail: "WebGPU failed. Loading the smaller WASM model.", fallback: true, progress: null });
      try {
        await loadFallback();
        return;
      } catch (fallbackError) {
        console.warn("In-page WASM fallback failed, reloading", fallbackError);
        location.reload();
        await new Promise(() => undefined);
        return;
      }
    }
  } else if (primary.device === "webgpu") {
    emit({
      detail: skipWebgpu
        ? "WebGPU failed earlier in this tab. Loading the smaller WASM model."
        : preferWasm()
          ? "Loading the compact model that runs well on phones."
          : "No usable WebGPU in this browser. Loading the smaller WASM model.",
      fallback: true,
      progress: null,
    });
  }

  await loadFallback();
}

async function loadFallback(): Promise<void> {
  const fallback = await resolveSpec("fallback");
  const fallbackRemote = (await hasLocalWeights("fallback")) ? null : remoteIdFor(fallback);
  emit({
    detail: fallbackRemote ? "Downloading the smaller model from Hugging Face" : status.detail,
  });
  await loadSpec(fallback, "wasm", fallbackRemote);
}

function remoteIdFor(spec: ModelSpec): string | null {
  if (!pagesLoadsFromHuggingFace()) return null;
  if (spec.id === "finetuned" && !import.meta.env.VITE_FINETUNED_REPO) return REMOTE_REPOS.base;
  return REMOTE_REPOS[spec.id];
}

function friendlyLoadError(message: string): string {
  if (/not found locally|Could not locate file|404/i.test(message)) {
    return pagesLoadsFromHuggingFace()
      ? "The model could not be downloaded from Hugging Face. Reconnect once so Shadow can cache it."
      : "The model files are not on this site yet. From the project folder run npm run fetch-model, then rebuild.";
  }
  return message;
}

export function promptMessages(messages: ChatMessage[]): { role: "system" | "user" | "assistant"; content: string }[] {
  const recent: { role: "user" | "assistant"; content: string }[] = [];
  let budget = CONTEXT_CHAR_BUDGET;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || (message.role !== "user" && message.role !== "assistant")) continue;
    if (!message.content.trim()) continue;
    if (message.content.length > budget && recent.length > 0) break;
    recent.push({ role: message.role, content: message.content });
    budget -= message.content.length;
  }
  recent.reverse();
  return [{ role: "system", content: PERSONA_PROMPT }, ...recent];
}

export async function generateReply(
  messages: ChatMessage[],
  onText: (chunk: string) => void,
): Promise<{ text: string; tokens: number; tokensPerSec: number }> {
  if (!generator || !activeDevice) {
    throw new Error("The model is not ready yet.");
  }
  const stopping = new InterruptableStoppingCriteria();
  stopNow = stopping;
  const started = performance.now();
  let tokens = 0;
  let text = "";
  const streamer = new TextStreamer(generator.tokenizer, {
    skip_prompt: true,
    skip_special_tokens: true,
    callback_function: (chunk: string) => {
      if (!chunk) return;
      text += chunk;
      onText(chunk);
    },
    token_callback_function: (batch: bigint[]) => {
      tokens += batch.length;
      const seconds = (performance.now() - started) / 1000;
      if (tokens > 0 && seconds > 0.25 && tokens % 4 === 0) {
        emit({ tokensPerSec: tokens / seconds, lastTokens: tokens });
      }
    },
  });

  try {
    const output = await generator(promptMessages(messages), {
      max_new_tokens: MAX_NEW_TOKENS,
      do_sample: false,
      repetition_penalty: 1.05,
      streamer,
      stopping_criteria: stopping,
    });
    if (!text.trim()) text = textFromOutput(output);
  } catch (error) {
    if (activeDevice === "webgpu") {
      // The GPU path died mid-reply. Switch to WASM in this page so the passphrase stays unlocked.
      sessionStorage.setItem("shadow-skip-webgpu", "1");
      emit({ phase: "loading", detail: "WebGPU failed. Switching to the smaller WASM model.", fallback: true, progress: null });
      try {
        await loadFallback();
      } catch (fallbackError) {
        emit({ phase: "error", error: fallbackError instanceof Error ? fallbackError.message : "The model failed to load.", progress: null });
        throw fallbackError;
      }
      throw new Error("WebGPU failed on this device, so Shadow switched to the smaller model. Send your message again.");
    }
    throw error;
  } finally {
    if (stopNow === stopping) stopNow = null;
  }

  const seconds = Math.max((performance.now() - started) / 1000, 0.001);
  const tokensPerSec = tokens > 0 ? tokens / seconds : text.length / 4 / seconds;
  emit({ tokensPerSec, lastTokens: tokens || null });
  return { text: text.trim(), tokens, tokensPerSec };
}

function textFromOutput(output: unknown): string {
  const first = Array.isArray(output) ? output[0] : null;
  if (!first || typeof first !== "object" || !("generated_text" in first)) return "";
  const generated = (first as { generated_text?: unknown }).generated_text;
  if (typeof generated === "string") return generated;
  if (!Array.isArray(generated)) return "";
  for (let index = generated.length - 1; index >= 0; index -= 1) {
    const message = generated[index] as { role?: string; content?: unknown };
    if (message?.role === "assistant" && typeof message.content === "string") return message.content;
  }
  return "";
}
