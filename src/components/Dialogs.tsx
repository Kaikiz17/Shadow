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
            Chats stay in an encrypted vault on this device. Your passphrase is never stored and never sent.
          </DialogDescription>

          {confirming ? (
            <div className="mt-5 rounded-lg border border-danger/50 bg-ink-sunken p-4">
              <p className="text-sm leading-6">
                This permanently deletes every saved chat, the passphrase, and the offline copy of Shadow.
                The next visit will download the model again.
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
                  {model.label || "Not ready yet"}
                  {model.backend === "WebGPU" ? " · GPU" : model.backend ? " · On this device" : ""}
                  {model.tokensPerSec != null ? ` · ${model.tokensPerSec.toFixed(1)} tok/s on the last reply` : ""}
                </p>
                <p className="text-muted">{model.detail}</p>
                <div className="mt-3 grid grid-cols-2 gap-2" role="radiogroup" aria-label="Model">
                  {(
                    [
                      ["smart", "Smart (default)", "The full model, when this device can run it"],
                      ["fast", "Lite — fastest", "A compact model for quicker replies"],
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
                {model.upgrade ? (
                  <p className="mt-2 text-xs text-faint" data-testid="upgrade-line">
                    Downloading Smart in the background: {Math.round(model.upgrade.loaded / 1e6)} of {Math.round(model.upgrade.total / 1e6)} MB. You can keep chatting on Lite.
                  </p>
                ) : null}
                {model.note ? <p className="mt-2 text-xs text-faint" data-testid="model-note">{model.note}</p> : null}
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
                    On iPhone, open Share and tap Add to Home Screen. On a computer, use the browser's install or app menu after the model has loaded once.
                  </p>
                )}
              </section>
              <section>
                <h2 className="font-medium text-paper">Files and photos</h2>
                <p className="text-muted">
                  Attach a text or code file and ask about it. Pictures stay on this device; Shadow doesn't interpret images yet.
                </p>
              </section>
              <section>
                <h2 className="font-medium text-paper">Privacy</h2>
                <p className="text-muted">
                  {pagesLoadsFromHuggingFace()
                    ? "Chats are encrypted on this device and never leave it. The only download is the model, once, with no chat text attached. After that, Shadow works offline. The network seal counts every attempt to send data."
                    : "Chats are encrypted on this device and never leave it. The model is stored on this site, so Shadow can work fully offline. The network seal counts every attempt to send data."}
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
            The seal counts data this page tries to send. On-device chats send none: the model downloads once, then the counter stays at 0. In Cloud mode, messages are encrypted · sent only to your Shadow server · nothing stored. Every other host stays blocked.
          </DialogDescription>
          <p className="mt-4 font-serif text-4xl text-paper" data-testid="bytes-sent">
            {net.externalSucceeded > 0 ? "Leak" : `${net.bytesSent} bytes sent`}
          </p>
          <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
            <Stat label="Attempts" value={String(net.attempts)} />
            <Stat label="Blocked" value={String(net.blocked)} />
            <Stat label="Local reads" value={String(net.sameOrigin)} />
            <Stat label="Off-site allowed" value={String(net.externalSucceeded)} />
            <Stat label="Model downloads" value={String(net.modelDownloads ?? 0)} />
            <Stat label="Encrypted to your server" value={`${net.cloudRequests ?? 0} · ${(net.cloudBytes ?? 0).toLocaleString()} B`} />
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
            {running ? "Testing…" : "Leak test"}
          </Button>
          {probes.length > 0 ? (
            <ul className="mt-4 space-y-2 text-sm" data-testid="leak-result">
              {probes.map((probe) => (
                <li key={probe.kind} className="rounded-md border border-line px-3 py-2">
                  <span className="font-medium">{probe.kind === "xhr" ? "Request" : probe.kind === "websocket" ? "Connection" : probe.kind === "fetch" ? "Request" : probe.kind}</span>
                  {" · "}
                  <span className={probe.result === "succeeded" ? "text-danger" : "text-seal"}>
                    {probe.result === "succeeded" ? "Left the browser" : probe.result === "blocked" ? "Blocked" : "Failed"}
                  </span>
                  {probe.result === "succeeded" && probe.detail ? <span className="mt-1 block text-faint">{probe.detail}</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
          <h2 className="mt-6 text-sm font-medium">Recent attempts</h2>
          <ul className="mt-2 max-h-48 space-y-2 overflow-auto text-xs text-muted">
            {net.log.length === 0 ? <li>No attempts yet.</li> : null}
            {net.log.slice(0, 12).map((entry, index) => (
              <li key={`${entry.url}-${index}`} className="break-all">
                {entry.kind === "model"
                  ? "Model download"
                  : `${entry.kind === "websocket" ? "WebSocket" : entry.kind === "xhr" ? "Request" : entry.kind === "beacon" ? "Beacon" : "Request"} · ${entry.external ? "off-site" : "on this device"} · ${entry.blocked ? "blocked" : "allowed"}`}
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
