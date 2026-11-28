/// <reference lib="webworker" />
// Must be the first import: it wraps fetch before transformers.js captures it.
import "./worker-guard";
/**
 * All model work runs here, off the main thread. onnxruntime's multi-threaded WASM can
 * deadlock or starve when it runs on a phone's main thread, which is what left replies stuck on "…".
 */
import {
  AutoModelForCausalLM,
  AutoTokenizer,
  InterruptableStoppingCriteria,
  TextStreamer,
  env,
  type DataType,
  type PreTrainedModel,
  type PreTrainedTokenizer,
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
  externalData?: boolean;
};
type GenerateMsg = {
  type: "generate";
  id: number;
  messages: { role: string; content: string }[];
  maxNewTokens: number;
  sample: boolean;
  temperature: number;
  debugStall?: boolean;
};
type InMsg = LoadMsg | GenerateMsg | { type: "interrupt" };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
let model: PreTrainedModel | null = null;
let tokenizer: PreTrainedTokenizer | null = null;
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
  const options = { local_files_only: msg.local, progress_callback: onProgress };
  tokenizer = await AutoTokenizer.from_pretrained(msg.model, options);
  model = await AutoModelForCausalLM.from_pretrained(msg.model, {
    ...options,
    dtype: msg.dtype as DataType,
    device: msg.device,
    ...(msg.externalData ? { use_external_data_format: true } : {}),
  } as never);
  let warmTps: number | null = null;
  if (msg.warmup) {
    ctx.postMessage({ type: "warming" });
    const result = await run([{ role: "user", content: "Say hi." }], 8, false, 0, null);
    warmTps = result.tokens > 1 ? (result.tokens - 1) / Math.max(0.001, (result.ms - result.firstMs) / 1000) : null;
  }
  ctx.postMessage({ type: "ready", warmTps, threads: wasm?.numThreads ?? null, device: msg.device });
}

function encode(messages: { role: string; content: string }[]) {
  if (!tokenizer) throw new Error("The model is not ready yet.");
  // enable_thinking=false keeps Qwen3 in fast, non-thinking mode; other templates ignore it.
  return tokenizer.apply_chat_template(messages as never, {
    add_generation_prompt: true,
    return_dict: true,
    enable_thinking: false,
  } as never) as unknown as Record<string, unknown>;
}

async function run(
  messages: { role: string; content: string }[],
  maxNewTokens: number,
  sample: boolean,
  temperature: number,
  id: number | null,
): Promise<{ text: string; tokens: number; ms: number; firstMs: number }> {
  if (!model || !tokenizer) throw new Error("The model is not ready yet.");
  const stopping = new InterruptableStoppingCriteria();
  if (id != null) stopper = stopping;
  let tokens = 0;
  let firstMs = 0;
  const started = performance.now();
  let text = "";
  let inThink = false;
  const streamer = new TextStreamer(tokenizer, {
    skip_prompt: true,
    skip_special_tokens: true,
    callback_function: (raw: string) => {
      if (!raw) return;
      // Drop any reasoning block a model might still emit.
      let chunk = raw;
      if (chunk.includes("<think>")) inThink = true;
      if (inThink) {
        const close = chunk.indexOf("</think>");
        if (close === -1) return;
        inThink = false;
        chunk = chunk.slice(close + "</think>".length);
      }
      if (!text) chunk = chunk.replace(/^\s+/, "");
      if (!chunk) return;
      text += chunk;
      if (id != null) ctx.postMessage({ type: "chunk", id, chunk });
    },
    token_callback_function: (batch: bigint[]) => {
      tokens += batch.length;
      if (tokens === batch.length) firstMs = performance.now() - started;
      if (id != null) ctx.postMessage({ type: "token", id, tokens, ms: performance.now() - started });
    },
  });
  try {
    const inputs = encode(messages);
    await model.generate({
      ...inputs,
      max_new_tokens: maxNewTokens,
      do_sample: sample,
      ...(sample ? { temperature, top_p: 0.9 } : {}),
      repetition_penalty: 1.1,
      streamer,
      stopping_criteria: stopping,
    } as never);
  } finally {
    if (stopper === stopping) stopper = null;
  }
  return { text, tokens, ms: performance.now() - started, firstMs };
}

async function generate(msg: GenerateMsg) {
  // Test hook: hang like a deadlocked runtime so the watchdog has to recover.
  if (msg.debugStall) await new Promise(() => undefined);
  const result = await run(msg.messages, msg.maxNewTokens, msg.sample, msg.temperature, msg.id);
  ctx.postMessage({ type: "done", id: msg.id, text: result.text, tokens: result.tokens, ms: result.ms });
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
