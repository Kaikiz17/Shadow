import { useEffect, useState } from "react";
import { probeGpu, subscribeModel, type GpuInfo, type ModelStatus } from "../lib/engine";

/** Diagnostics overlay, only rendered with ?debug=1. */
export function DebugPanel() {
  const [model, setModel] = useState<ModelStatus | null>(null);
  const [gpu, setGpu] = useState<GpuInfo | null>(null);
  const [open, setOpen] = useState(true);
  useEffect(() => subscribeModel(setModel), []);
  useEffect(() => {
    void probeGpu().then(setGpu);
  }, []);
  let bench = "";
  try {
    bench = localStorage.getItem("shadow-bench") ?? "";
  } catch {
    /* ignore */
  }
  const rows: [string, string][] = [
    ["navigator.gpu", gpu ? (gpu.present ? "present" : "absent") : "…"],
    ["adapter", gpu ? (gpu.adapter ? gpu.info : `none${gpu.error ? ` (${gpu.error})` : ""}`) : "…"],
    ["maxBufferSize", gpu?.maxBufferSize != null ? `${(gpu.maxBufferSize / 1048576).toFixed(0)} MB` : "-"],
    ["maxStorageBufferBindingSize", gpu?.maxStorageBufferBindingSize != null ? `${(gpu.maxStorageBufferBindingSize / 1048576).toFixed(0)} MB` : "-"],
    ["shader-f16", gpu ? String(gpu.f16) : "…"],
    ["crossOriginIsolated", String(globalThis.crossOriginIsolated)],
    ["SharedArrayBuffer", typeof SharedArrayBuffer],
    ["hardwareConcurrency", String(navigator.hardwareConcurrency ?? "?")],
    ["wasm numThreads", model?.threadsInUse != null ? String(model.threadsInUse) : model?.backend === "WebGPU" ? "n/a (GPU)" : "-"],
    ["phase", model ? `${model.phase}${model.forced ? ` (forced ${model.forced})` : ""}` : "…"],
    ["backend", model?.backend || "-"],
    ["model", model ? `${model.label} ${model.repo}` : "-"],
    ["dtype", model?.dtype || "-"],
    ["last tok/s", model?.tokensPerSec != null ? `${model.tokensPerSec.toFixed(1)} (${model.lastTokens ?? 0} tokens, first ${model.firstTokenMs ?? "?"} ms)` : "-"],
    ["upgrade", model?.upgrade ? `${model.upgrade.label} ${(model.upgrade.loaded / 1e6).toFixed(0)}/${(model.upgrade.total / 1e6).toFixed(0)} MB` : "-"],
    ["note", model?.note || "-"],
    ["last error", model?.lastError || model?.error || "-"],
    ["benchmark", bench || "-"],
  ];
  return (
    <div
      data-testid="debug-panel"
      className="fixed left-1 top-1 z-[100] max-h-[45vh] max-w-[95vw] overflow-auto rounded-lg border border-white/20 bg-black/90 p-2 font-mono text-[10px] leading-tight text-green-300 shadow-lg"
    >
      <button type="button" className="mb-1 text-white underline" onClick={() => setOpen(!open)}>
        debug {open ? "▾" : "▸"}
      </button>
      {open && (
        <table>
          <tbody>
            {rows.map(([k, v]) => (
              <tr key={k}>
                <td className="pr-2 align-top text-white/60">{k}</td>
                <td className="break-all">{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
