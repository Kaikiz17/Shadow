/** Pure backend/model selection logic (no DOM access) so it can be unit tested. */

export type ModelKey = "qwen3" | "lfm2" | "smollm2-360m" | "smollm2-135m";
export type ForceKey = "webgpu-q4f16" | "webgpu-q4" | "wasm";
export type Device = "webgpu" | "wasm";

export type ModelInfo = {
  key: ModelKey;
  label: string;
  repo: string;
  tier: "smart" | "mid" | "fast";
  /** dtype on WASM. */
  wasmDtype: string;
  /** Approximate download bytes per dtype. */
  bytes: Record<string, number>;
  /** Weights live in a separate .onnx_data file. */
  externalData?: boolean;
};

export const MODELS: Record<ModelKey, ModelInfo> = {
  qwen3: {
    key: "qwen3",
    label: "Smart",
    repo: "onnx-community/Qwen3-0.6B-ONNX",
    tier: "smart",
    wasmDtype: "int8",
    bytes: { q4f16: 571_000_000, q4: 920_000_000, int8: 619_000_000 },
  },
  lfm2: {
    key: "lfm2",
    label: "LFM2-350M",
    repo: "onnx-community/LFM2-350M-ONNX",
    tier: "mid",
    wasmDtype: "q4",
    bytes: { q4: 294_000_000, q4f16: 255_000_000 },
    externalData: true,
  },
  "smollm2-360m": {
    key: "smollm2-360m",
    label: "Balanced",
    repo: "HuggingFaceTB/SmolLM2-360M-Instruct",
    tier: "mid",
    wasmDtype: "q4",
    bytes: { q4: 388_000_000, q4f16: 273_000_000, int8: 365_000_000 },
  },
  "smollm2-135m": {
    key: "smollm2-135m",
    label: "Lite",
    repo: "HuggingFaceTB/SmolLM2-135M-Instruct",
    tier: "fast",
    wasmDtype: "int8",
    bytes: { int8: 137_000_000, q4: 137_000_000, q4f16: 137_000_000 },
  },
};

export type Overrides = { debug: boolean; local: boolean; force: ForceKey | null; model: ModelKey | null };

export function parseOverrides(search: string): Overrides {
  const params = new URLSearchParams(search);
  const force = params.get("force");
  const model = params.get("model");
  return {
    debug: params.get("debug") === "1",
    local: params.get("local") === "1" || params.get("debug") === "1",
    force: force === "webgpu-q4f16" || force === "webgpu-q4" || force === "wasm" ? force : null,
    model: model != null && model in MODELS ? (model as ModelKey) : null,
  };
}

/** WebGPU dtype: q4f16 needs the shader-f16 feature; otherwise q4 (fp32 math). */
export function gpuDtype(f16: boolean): "q4f16" | "q4" {
  return f16 ? "q4f16" : "q4";
}

export function threadCount(isolated: boolean, cores: number | undefined): number {
  if (!isolated) return 1;
  return Math.max(1, Math.min(4, cores || 1));
}

export type Candidate = { model: ModelKey; device: Device; dtype: string; minTps: number; onlyIfPrevFailed?: boolean };

/** Minimum measured tokens/sec for each step to be worth using over Lite. */
export const THRESHOLDS = {
  /** Smart on WebGPU must beat this in its warm-up benchmark. */
  gpuSmart: 8,
  /** Smart on CPU: only tried when Lite itself is this fast (fast desktops). */
  liteForCpuSmart: 16,
  cpuSmart: 5,
  /** Middle model: tried only on multi-threaded WASM when Lite reaches this. */
  liteForMid: 8,
  mid: 6,
};

export const MID_MODEL: ModelKey = "smollm2-360m";

export type Probe = { gpu: boolean; f16: boolean; threads: number; liteTps: number | null; skipGpu?: boolean };

/** Upgrade candidates after Lite has loaded, best first. Each one is benchmarked; the first that passes wins. */
export function upgradeCandidates(p: Probe): Candidate[] {
  const out: Candidate[] = [];
  const lite = p.liteTps ?? 0;
  if (p.gpu && !p.skipGpu) {
    out.push({ model: "qwen3", device: "webgpu", dtype: gpuDtype(p.f16), minTps: THRESHOLDS.gpuSmart });
    // q4f16 can fail on some drivers; q4 (fp32 math) is the GPU retry, only if q4f16 failed to load.
    if (p.f16) out.push({ model: "qwen3", device: "webgpu", dtype: "q4", minTps: THRESHOLDS.gpuSmart, onlyIfPrevFailed: true });
  }
  if (lite >= THRESHOLDS.liteForCpuSmart) out.push({ model: "qwen3", device: "wasm", dtype: MODELS.qwen3.wasmDtype, minTps: THRESHOLDS.cpuSmart });
  // Middle model. LFM2-350M q4 can't load on WASM in onnxruntime-web 1.31 (no CPU kernel for
  // GatherBlockQuantized), so it is test-only via ?model=lfm2; SmolLM2-360M q4 fills this slot.
  if (p.threads > 1 && lite >= THRESHOLDS.liteForMid) out.push({ model: MID_MODEL, device: "wasm", dtype: MODELS[MID_MODEL].wasmDtype, minTps: THRESHOLDS.mid });
  return out;
}

/** Which candidate to use given measured speeds (null = failed to load). Returns null for Lite. */
export function pickFromBenchmarks(candidates: Candidate[], measured: (number | null)[]): Candidate | null {
  for (let i = 0; i < candidates.length; i += 1) {
    const tps = measured[i];
    if (tps != null && tps >= candidates[i].minTps) return candidates[i];
  }
  return null;
}

/** Plan for ?force= / ?model= test URLs. Bypasses the speed check and fallbacks. */
/** f16: null when no WebGPU adapter. */
export function forcedCandidate(o: Overrides, f16: boolean | null): Candidate | null {
  if (!o.force && !o.model) return null;
  const model = o.model ?? "qwen3";
  const info = MODELS[model];
  if (o.force === "wasm") return { model, device: "wasm", dtype: info.wasmDtype, minTps: 0 };
  if (o.force === "webgpu-q4f16") return { model, device: "webgpu", dtype: "q4f16", minTps: 0 };
  if (o.force === "webgpu-q4") return { model, device: "webgpu", dtype: "q4", minTps: 0 };
  // ?model= alone: GPU if available, else WASM.
  return f16 === null ? { model, device: "wasm", dtype: info.wasmDtype, minTps: 0 } : { model, device: "webgpu", dtype: gpuDtype(f16), minTps: 0 };
}

export function deviceSignature(d: { cores?: number; memory?: number; gpu?: string; f16: boolean; isolated: boolean }): string {
  return ["v1", d.cores ?? 0, d.memory ?? 0, d.gpu || "nogpu", d.f16 ? "f16" : "nof16", d.isolated ? "coi" : "nocoi"].join("|");
}
