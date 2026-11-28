import type { LeakProbe, NetState } from "./types";

declare global {
  interface Window {
    shadowNet: {
      getState: () => NetState;
      subscribe: (fn: (state: NetState) => void) => () => void;
      leakTest: () => Promise<LeakProbe[]>;
      noteModelDownload?: (url: string) => void;
    };
  }
}

export {};
