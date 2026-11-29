import { describe, expect, it } from "vitest";
import { canStart, creditOk, instanceState, parseTunnelUrl, pruneStarts, reportFresh, validReportUrl } from "../../cloud/wake-worker/logic.js";

describe("wake worker logic", () => {
  it("parses a tunnel URL from a Vast label and rejects anything else", () => {
    expect(parseTunnelUrl("shadow https://mins-featuring-munich-moses.trycloudflare.com")).toBe(
      "https://mins-featuring-munich-moses.trycloudflare.com",
    );
    expect(parseTunnelUrl("https://evil.example.com")).toBe("");
    expect(validReportUrl("https://mins-featuring-munich-moses.trycloudflare.com")).toBe(true);
    expect(validReportUrl("https://not-a-tunnel.workers.dev")).toBe(false);
  });

  it("maps instance status to asleep, waking, or ready", () => {
    const url = "https://mins-featuring-munich-moses.trycloudflare.com";
    const now = 1_000_000;
    expect(instanceState({ actual_status: "exited", intended_status: "stopped", label: "" }, now, 0)).toEqual({ state: "asleep" });
    expect(instanceState({ actual_status: "running", intended_status: "running", label: `shadow ${url}` }, now, 0)).toEqual({
      state: "ready",
      url,
    });
    expect(instanceState({ actual_status: "loading", intended_status: "running", label: "" }, now, 0).state).toBe("waking");
    expect(instanceState({ actual_status: "exited", intended_status: "stopped", label: "" }, now, now + 60_000).state).toBe("waking");
  });

  it("enforces the credit floor and the hourly start cap", () => {
    expect(creditOk(1.7, 1.7)).toBe(true);
    expect(creditOk(1.69, 1.7)).toBe(false);
    expect(creditOk("nope", 1.7)).toBe(false);
    const now = 3_600_000;
    const starts = pruneStarts([now - 3_599_000, now - 1000, now - 4_000_000], now);
    expect(starts).toEqual([now - 3_599_000, now - 1000]);
    expect(canStart(starts, 3, now)).toBe(true);
    expect(canStart([...starts, now], 3, now)).toBe(false);
  });

  it("rejects stale report timestamps", () => {
    expect(reportFresh(1000, 1000)).toBe(true);
    expect(reportFresh(1000, 1000 + 121)).toBe(false);
  });
});
