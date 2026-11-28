import { useEffect, useState } from "react";
import type { NetState } from "../types";

const empty: NetState = {
  bytesSent: 0,
  attempts: 0,
  blocked: 0,
  externalAttempts: 0,
  externalBlocked: 0,
  externalSucceeded: 0,
  sameOrigin: 0,
  log: [],
};

export function useNet(): NetState {
  const [state, setState] = useState<NetState>(() => window.shadowNet?.getState() ?? empty);
  useEffect(() => {
    if (!window.shadowNet) return;
    return window.shadowNet.subscribe(setState);
  }, []);
  return state;
}

export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function useKeyboardInset(): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const apply = () => {
      const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      document.documentElement.style.setProperty("--kb", `${inset}px`);
    };
    apply();
    viewport.addEventListener("resize", apply);
    viewport.addEventListener("scroll", apply);
    return () => {
      viewport.removeEventListener("resize", apply);
      viewport.removeEventListener("scroll", apply);
    };
  }, []);
}
