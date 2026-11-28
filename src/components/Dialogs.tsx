import { useEffect, useState } from "react";
import { pagesLoadsFromHuggingFace } from "../config";
import { setModelChoice, type ModelStatus } from "../lib/engine";
import { formatBytes } from "../lib/time";
import { wipeAndReload } from "../lib/wipe";
import type { NetState } from "../types";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";

type InstallEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: string }>;
};

export function SettingsDialog({
  open,
  onOpenChange,
  model,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  model: ModelStatus;
}) {
  const [confirming, setConfirming] = useState(false);
  const [wiping, setWiping] = useState(false);
  const [install, setInstall] = useState<InstallEvent | null>(null);
  const [storage, setStorage] = useState<string>("");

  function requestOpen(next: boolean) {
    if (!next) setConfirming(false);
    onOpenChange(next);
  }

  useEffect(() => {
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setInstall(event as InstallEvent);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);

  useEffect(() => {
    if (!open || !navigator.storage?.estimate) return;
    let cancelled = false;
    navigator.storage.estimate().then((estimate) => {
      if (cancelled) return;
      const usage = estimate.usage ?? 0;
      const quota = estimate.quota ?? 0;
      setStorage(`${formatBytes(usage)} used of about ${formatBytes(quota)}`);
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={requestOpen}>
      <DialogContent>
        <div className="overflow-y-auto px-5 py-5">
          <DialogTitle className="font-serif text-2xl">Settings</DialogTitle>
          <DialogDescription className="mt-2 text-sm leading-6 text-muted">
            Shadow keeps chats in an encrypted vault in this browser. The passphrase is never written down and never sent.
          </DialogDescription>

          {confirming ? (
            <div className="mt-5 rounded-lg border border-danger/50 bg-ink-sunken p-4">
              <p className="text-sm leading-6">
                This deletes the encrypted chats, the passphrase check, the cached model, and the offline copy of the app.
                The next visit downloads the model again.
              </p>
              <div className="mt-4 flex gap-2">
                <Button variant="outline" onClick={() => setConfirming(false)} disabled={wiping}>
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  data-testid="wipe-confirm"
                  disabled={wiping}
                  onClick={() => {
                    setWiping(true);
                    void wipeAndReload();
                  }}
                >
                  {wiping ? "Wiping…" : "Delete all of it"}
                </Button>
              </div>
            </div>
          ) : (
            <div className="mt-5 space-y-5 text-sm leading-6">
              <section>
                <h2 className="font-medium text-paper">Model</h2>
                <p className="text-muted">
                  {model.label || "Not loaded"}
                  {model.backend ? ` · ${model.backend}` : ""}
                  {model.tokensPerSec != null ? ` · ${model.tokensPerSec.toFixed(1)} tok/s on the last reply` : ""}
                </p>
                <p className="text-muted">{model.detail}</p>
                <div className="mt-3 grid grid-cols-3 gap-2" role="radiogroup" aria-label="Model">
                  {(
                    [
                      ["auto", "Auto", "Smart when this device can run it"],
                      ["smart", "Smart", "Qwen2.5-0.5B, better answers"],
                      ["fast", "Fast", "SmolLM2-135M, quickest"],
                    ] as const
                  ).map(([id, name, hint]) => (
                    <button
                      key={id}
                      type="button"
                      role="radio"
                      aria-checked={model.choice === id}
                      data-testid={`model-${id}`}
                      onClick={() => setModelChoice(id)}
                      className={`rounded-md border px-2 py-2 text-left ${model.choice === id ? "border-seal bg-ink-sunken" : "border-line"}`}
                    >
                      <span className="block font-medium text-paper">{name}</span>
                      <span className="block text-xs leading-4 text-faint">{hint}</span>
                    </button>
                  ))}
                </div>
                {model.choice === "smart" && model.tier === "smart" && model.backend === "WASM" ? (
                  <p className="mt-2 text-xs text-faint">No fast GPU here, so Smart runs on the CPU: a bigger download and slower replies.</p>
                ) : null}
                {model.choice !== "fast" && model.tier === "fast" && model.fallback ? (
                  <p className="mt-2 text-xs text-faint">Smart did not run on this device, so Shadow switched to Fast.</p>
                ) : null}
              </section>
              <section>
                <h2 className="font-medium text-paper">Install</h2>
                {install ? (
                  <Button
                    className="mt-2"
                    onClick={() => {
                      void install.prompt();
                    }}
                  >
                    Install Shadow
                  </Button>
                ) : (
                  <p className="text-muted">
                    On iPhone, use Share, then Add to Home Screen. On desktop, use the browser's install or app menu after the model has loaded once.
                  </p>
                )}
              </section>
              <section>
                <h2 className="font-medium text-paper">Camera questions</h2>
                <p className="text-muted">
                  Not in this build. A second vision model is another large download and another model in memory. On mid-range phones that often freezes the tab and takes the chat down with it. Chat stays on one model path that can finish.
                </p>
              </section>
              <section>
                <h2 className="font-medium text-paper">What is enforced</h2>
                <p className="text-muted">
                  {pagesLoadsFromHuggingFace()
                    ? "GitHub Pages cannot store the model files (they are larger than 100 MB). This build may download them once from Hugging Face. That download is a GET with no chat text. After it is cached, replies send nothing. Chats are AES-GCM ciphertext in IndexedDB. The seal counts fetch, XHR, WebSocket, and beacon attempts. Anything other than this site or Hugging Face is blocked."
                    : "The page's content security policy allows connections only to this site. The model runtime refuses remote weights. Chats are AES-GCM ciphertext in IndexedDB. The seal counts fetch, XHR, WebSocket, and beacon attempts."}
                </p>
                {storage ? <p className="mt-2 text-faint">{storage}</p> : null}
              </section>
              <Button variant="danger" data-testid="wipe" onClick={() => setConfirming(true)}>
                Wipe everything
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function MonitorDialog({
  open,
  onOpenChange,
  net,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  net: NetState;
}) {
  const [running, setRunning] = useState(false);
  const [probes, setProbes] = useState<{ kind: string; result: string; detail: string }[]>([]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <div className="overflow-y-auto px-5 py-5">
          <DialogTitle className="font-serif text-2xl">Network seal</DialogTitle>
          <DialogDescription className="mt-2 text-sm leading-6 text-muted">
            Bytes sent counts request bodies. A chat sends none. On this copy the model is on the site. A GitHub Pages copy downloads it once from Hugging Face, then stays at 0.
          </DialogDescription>
          <p className="mt-4 font-serif text-4xl text-paper" data-testid="bytes-sent">
            {net.externalSucceeded > 0 ? "Leak" : `${net.bytesSent} bytes sent`}
          </p>
          <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
            <Stat label="Attempts" value={String(net.attempts)} />
            <Stat label="Blocked" value={String(net.blocked)} />
            <Stat label="Same-origin reads" value={String(net.sameOrigin)} />
            <Stat label="External allowed" value={String(net.externalSucceeded)} />
            <Stat label="Model downloads" value={String(net.modelDownloads ?? 0)} />
          </dl>
          <Button
            className="mt-4"
            variant="outline"
            data-testid="leak-test"
            disabled={running}
            onClick={() => {
              setRunning(true);
              void window.shadowNet
                .leakTest()
                .then(setProbes)
                .finally(() => setRunning(false));
            }}
          >
            {running ? "Probing…" : "Leak test"}
          </Button>
          {probes.length > 0 ? (
            <ul className="mt-4 space-y-2 text-sm" data-testid="leak-result">
              {probes.map((probe) => (
                <li key={probe.kind} className="rounded-md border border-line px-3 py-2">
                  <span className="font-medium capitalize">{probe.kind}</span>
                  {" · "}
                  <span className={probe.result === "succeeded" ? "text-danger" : "text-seal"}>
                    {probe.result === "succeeded" ? "Left the browser" : probe.result === "blocked" ? "Blocked" : "Failed"}
                  </span>
                  {probe.detail ? <span className="mt-1 block text-faint">{probe.detail}</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
          <h2 className="mt-6 text-sm font-medium">Recent attempts</h2>
          <ul className="mt-2 max-h-48 space-y-2 overflow-auto text-xs text-muted">
            {net.log.length === 0 ? <li>No attempts yet.</li> : null}
            {net.log.slice(0, 12).map((entry, index) => (
              <li key={`${entry.url}-${index}`} className="break-all">
                {entry.kind.toUpperCase()} {entry.method} {entry.external ? "external" : "local"}{" "}
                {entry.blocked ? "blocked" : `${entry.bytesSent} B`} · {entry.url}
              </li>
            ))}
          </ul>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-line px-3 py-2">
      <dt className="text-faint">{label}</dt>
      <dd className="text-lg text-paper tabular-nums">{value}</dd>
    </div>
  );
}
