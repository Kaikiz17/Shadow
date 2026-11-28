/// <reference lib="webworker" />
// Must be the first import: it wraps fetch before transformers.js captures it.
import "./worker-guard";
/**
 * All model work runs here, off the main thread. onnxruntime's multi-threaded WASM can
 * deadlock or starve when it runs on a phone's main thread, which is what left replies stuck on "…".
 */
import {
  InterruptableStoppingCriteria,
  TextStreamer,
  env,
  pipeline,
  type DataType,
  type TextGenerationPipeline,
} from "@huggingface/transformers";

type LoadMsg = {
  type: "load";
  model: string;
  local: boolean;
  localModelPath: string;
  dtype: string;
  device: "webgpu" | "wasm";
  threads: number;
  wasmMjs: string;
  wasmBin: string;
  warmup: boolean;
};
type GenerateMsg = {
  type: "generate";
  id: number;
  messages: { role: string; content: string }[];
  maxNewTokens: number;
  sample: boolean;
};
type InMsg = LoadMsg | GenerateMsg | { type: "interrupt" };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
let generator: TextGenerationPipeline | null = null;
let stopper: InterruptableStoppingCriteria | null = null;

const files = new Map<string, { loaded: number; total: number }>();
let lastProgress = 0;
function onProgress(event: { status?: string; file?: string; loaded?: number; total?: number; progress?: number }) {
  if (!event.file) return;
  if (event.status === "progress" || event.status === "done") {
    const prev = files.get(event.file) ?? { loaded: 0, total: 0 };
    const total = event.total ?? prev.total;
    const loaded = event.status === "done" ? Math.max(total, prev.loaded) : (event.loaded ?? prev.loaded);
    files.set(event.file, { loaded, total });
  } else if (event.status === "initiate" && !files.has(event.file)) {
    files.set(event.file, { loaded: 0, total: 0 });
  }
  const now = performance.now();
  if (event.status === "progress" && now - lastProgress < 250) return;
  lastProgress = now;
  let loaded = 0;
  let total = 0;
  for (const value of files.values()) {
    loaded += value.loaded;
    total += value.total;
  }
  ctx.postMessage({ type: "progress", loaded, total, file: event.file.split("/").pop() });
}

async function load(msg: LoadMsg) {
  env.allowRemoteModels = !msg.local;
  env.allowLocalModels = true;
  env.localModelPath = msg.localModelPath;
  // Completed files are kept in the Cache API, so reopening the app resumes from the files already done.
  env.useBrowserCache = true;
  env.useFS = false;
  env.useFSCache = false;
  env.useWasmCache = false;
  const wasm = env.backends.onnx.wasm;
  if (wasm) {
    wasm.numThreads = msg.threads;
    wasm.proxy = false;
    wasm.wasmPaths = { mjs: msg.wasmMjs, wasm: msg.wasmBin };
  }
  files.clear();
  generator = await pipeline("text-generation", msg.model, {
    dtype: msg.dtype as DataType,
    device: msg.device,
    local_files_only: msg.local,
    progress_callback: onProgress,
  });
  if (msg.warmup) {
    ctx.postMessage({ type: "warming" });
    await generator([{ role: "user", content: "Hi" }], { max_new_tokens: 2, do_sample: false });
  }
  ctx.postMessage({ type: "ready" });
}

async function generate(msg: GenerateMsg) {
  if (!generator) throw new Error("The model is not ready yet.");
  const stopping = new InterruptableStoppingCriteria();
  stopper = stopping;
  let tokens = 0;
  const started = performance.now();
  let text = "";
  const streamer = new TextStreamer(generator.tokenizer, {
    skip_prompt: true,
    skip_special_tokens: true,
    callback_function: (chunk: string) => {
      if (!chunk) return;
      text += chunk;
      ctx.postMessage({ type: "chunk", id: msg.id, chunk });
    },
    token_callback_function: (batch: bigint[]) => {
      tokens += batch.length;
      ctx.postMessage({ type: "token", id: msg.id, tokens, ms: performance.now() - started });
    },
  });
  try {
    await generator(msg.messages, {
      max_new_tokens: msg.maxNewTokens,
      do_sample: msg.sample,
      temperature: 0.6,
      top_p: 0.9,
      repetition_penalty: 1.1,
      streamer,
      stopping_criteria: stopping,
    });
  } finally {
    if (stopper === stopping) stopper = null;
  }
  ctx.postMessage({ type: "done", id: msg.id, text, tokens, ms: performance.now() - started });
}

ctx.onmessage = (event: MessageEvent<InMsg>) => {
  const msg = event.data;
  if (msg.type === "interrupt") {
    stopper?.interrupt();
    return;
  }
  if (msg.type === "load") {
    load(msg).catch((error: unknown) =>
      ctx.postMessage({ type: "error", stage: "load", message: error instanceof Error ? error.message : String(error) }),
    );
    return;
  }
  if (msg.type === "generate") {
    generate(msg).catch((error: unknown) =>
      ctx.postMessage({ type: "error", stage: "generate", id: msg.id, message: error instanceof Error ? error.message : String(error) }),
    );
  }
};
