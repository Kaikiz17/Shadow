import { describe, expect, it } from "vitest";
import { THRESHOLDS, deviceSignature, forcedCandidate, gpuDtype, parseOverrides, pickFromBenchmarks, threadCount, upgradeCandidates } from "../../src/lib/chooser";

describe("chooser", () => {
  it("parses overrides and ignores junk", () => {
    expect(parseOverrides("?debug=1&force=webgpu-q4&model=lfm2")).toEqual({ debug: true, local: true, force: "webgpu-q4", model: "lfm2" });
    expect(parseOverrides("?force=cuda&model=gemma")).toEqual({ debug: false, local: false, force: null, model: null });
    expect(parseOverrides("?local=1")).toEqual({ debug: false, local: true, force: null, model: null });
  });
  it("uses q4f16 only with shader-f16", () => {
    expect(gpuDtype(true)).toBe("q4f16");
    expect(gpuDtype(false)).toBe("q4");
  });
  it("threads: min(4, cores) when isolated, else 1", () => {
    expect(threadCount(true, 8)).toBe(4);
    expect(threadCount(true, 2)).toBe(2);
    expect(threadCount(false, 8)).toBe(1);
    expect(threadCount(true, undefined)).toBe(1);
  });
  it("tries WebGPU Smart on any adapter, phones included, with q4 when no f16", () => {
    const c = upgradeCandidates({ gpu: true, f16: false, threads: 4, liteTps: 9 });
    expect(c.map((x) => `${x.model}/${x.device}/${x.dtype}`)).toEqual(["qwen3/webgpu/q4", "smollm2-360m/wasm/q4"]);
  });
  it("skips middle model on one thread or slow Lite", () => {
    expect(upgradeCandidates({ gpu: false, f16: false, threads: 1, liteTps: 30 }).map((x) => x.model)).toEqual(["qwen3"]);
    expect(upgradeCandidates({ gpu: false, f16: false, threads: 4, liteTps: 3 })).toEqual([]);
    expect(upgradeCandidates({ gpu: true, f16: true, threads: 4, liteTps: 3, skipGpu: true })).toEqual([]);
  });
  it("picks the first candidate whose benchmark passes", () => {
    const c = upgradeCandidates({ gpu: true, f16: true, threads: 4, liteTps: 10 });
    expect(c.map((x) => x.dtype)).toEqual(["q4f16", "q4", "q4"]);
    expect(pickFromBenchmarks(c, [THRESHOLDS.gpuSmart + 1])?.dtype).toBe("q4f16");
    expect(pickFromBenchmarks(c, [null, THRESHOLDS.gpuSmart])?.dtype).toBe("q4");
    expect(pickFromBenchmarks(c, [2, null, THRESHOLDS.mid])?.model).toBe("smollm2-360m");
    expect(pickFromBenchmarks(c, [null, null, 1])).toBeNull();
  });
  it("forced plans bypass checks", () => {
    expect(forcedCandidate({ debug: true, force: null, model: null }, true)).toBeNull();
    expect(forcedCandidate({ debug: false, force: "webgpu-q4f16", model: null }, null)).toMatchObject({ model: "qwen3", device: "webgpu", dtype: "q4f16" });
    expect(forcedCandidate({ debug: false, force: "wasm", model: "lfm2" }, true)).toMatchObject({ device: "wasm", dtype: "q4" });
    expect(forcedCandidate({ debug: false, force: null, model: "smollm2-360m" }, false)).toMatchObject({ device: "webgpu", dtype: "q4" });
    expect(forcedCandidate({ debug: false, force: null, model: "qwen3" }, null)).toMatchObject({ device: "wasm", dtype: "int8" });
  });
  it("signature changes with isolation", () => {
    expect(deviceSignature({ cores: 8, f16: false, isolated: true })).not.toBe(deviceSignature({ cores: 8, f16: false, isolated: false }));
  });
});

import { cloudHistory } from "../../src/lib/engine";
describe("cloudHistory", () => {
  it("starts with a user turn and alternates", () => {
    const msgs = Array.from({ length: 17 }, (_, i) => ({ id: String(i), role: (i % 2 ? "assistant" : "user") as "user" | "assistant", content: `m${i}` }));
    const h = cloudHistory(msgs);
    expect(h[0].role).toBe("user");
    expect(h.every((m, i) => i === 0 || m.role !== h[i - 1].role)).toBe(true);
    expect(cloudHistory([{ id: "a", role: "user", content: "x" }, { id: "b", role: "user", content: "y" }])).toEqual([{ role: "user", content: "x\n\ny" }]);
  });
});

  it("includes a compressed picture on a user turn and does not invent vision text", () => {
    const jpeg = "data:image/jpeg;base64,aaaa";
    const h = cloudHistory([
      { id: "1", role: "user", content: "What is in this picture?", attachment: { name: "shot.jpg", kind: "image", image: jpeg, thumb: jpeg } },
    ]);
    expect(h).toHaveLength(1);
    expect(h[0].role).toBe("user");
    expect(h[0].content).toEqual([
      { type: "text", text: "What is in this picture?" },
      { type: "image_url", image_url: { url: jpeg } },
    ]);
  });

  it("only sends the latest picture, so earlier photos do not overflow the request", () => {
    const first = "data:image/jpeg;base64,aaaa";
    const second = "data:image/jpeg;base64,bbbb";
    const h = cloudHistory([
      { id: "1", role: "user", content: "first", attachment: { name: "a.jpg", kind: "image", image: first, thumb: first } },
      { id: "2", role: "assistant", content: "ok" },
      { id: "3", role: "user", content: "second", attachment: { name: "b.jpg", kind: "image", image: second, thumb: second } },
    ]);
    expect(h).toHaveLength(3);
    expect(typeof h[0].content).toBe("string");
    expect(String(h[0].content)).toMatch(/a\.jpg/);
    expect(h[2].content).toEqual([
      { type: "text", text: "second" },
      { type: "image_url", image_url: { url: second } },
    ]);
  });
