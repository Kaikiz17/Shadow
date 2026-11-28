/**
 * Stays "base". Two Vast LoRA attempts on 2026-11-27 both scored below this
 * checkpoint (attempt 2, 60 knowledge items: 0.917 vs 0.950, and persona fell).
 * Switch to "finetuned" only after a better export is in `public/models/finetuned`
 * or `VITE_FINETUNED_REPO`.
 */
export const ACTIVE_MODEL = "base" as "base" | "finetuned";

/** Shadow Cloud server public key (P-256, raw, base64). Pinned in the build: the app only talks to a server holding the matching private key. */
export const CLOUD_PUBKEY = "BBQ17HeaVmON1vLDVObGf/fe12VwUwqDkBj8MOr7O6/NTSv4xggCStqvKmAcnfY8Q3GHezvBD4qA2k++RPHV2Mw=";

export type ModelId = "base" | "finetuned" | "fallback";
export type ModelDevice = "webgpu" | "wasm";

export type ModelSpec = {
  id: ModelId;
  label: string;
  dtype: string;
  device: ModelDevice;
  parameters: string;
};

/** Defaults used when shadow.json is missing. Export overwrites the finetuned file. */
export const MODEL_DEFAULTS: Record<ModelId, ModelSpec> = {
  base: {
    id: "base",
    label: "Qwen2.5-0.5B-Instruct",
    dtype: "q4f16",
    device: "webgpu",
    parameters: "0.5B",
  },
  finetuned: {
    id: "finetuned",
    label: "Shadow Qwen2.5-0.5B",
    dtype: "q8",
    device: "webgpu",
    parameters: "0.5B",
  },
  fallback: {
    id: "fallback",
    label: "SmolLM2-135M-Instruct",
    dtype: "int8",
    device: "wasm",
    parameters: "135M",
  },
};

export const MAX_NEW_TOKENS = 256;
export const MAX_INPUT_CHARS = 4000;
export const CONTEXT_CHAR_BUDGET = 4500;
export const MAX_FILE_CHARS = 3000;

/**
 * Public Hugging Face repos. GitHub rejects files over 100 MB, and the ONNX
 * weights are 131 MB and 461 MB, so a GitHub Pages build loads these instead
 * of committing them. A fine-tune can override the base repo with
 * VITE_FINETUNED_REPO at build time.
 */
export const REMOTE_REPOS: Record<ModelId, string> = {
  base: "onnx-community/Qwen2.5-0.5B-Instruct",
  fallback: "HuggingFaceTB/SmolLM2-135M-Instruct",
  finetuned: import.meta.env.VITE_FINETUNED_REPO || "onnx-community/Qwen2.5-0.5B-Instruct",
};

export function pagesLoadsFromHuggingFace(): boolean {
  return import.meta.env.VITE_MODEL_SOURCE === "huggingface";
}
