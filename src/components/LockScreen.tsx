import { useState } from "react";
import type { FormEvent } from "react";
import type { ModelStatus } from "../lib/engine";
import type { NetState } from "../types";
import { Seal, Wordmark } from "./Seal";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

export function LockScreen({
  mode,
  busy,
  error,
  model,
  net,
  onCreate,
  onUnlock,
  onOpenMonitor,
  onOpenSettings,
}: {
  mode: "create" | "unlock";
  busy: boolean;
  error: string | null;
  model: ModelStatus;
  net: NetState;
  onCreate: (passphrase: string, confirm: string) => void;
  onUnlock: (passphrase: string) => void;
  onOpenMonitor: () => void;
  onOpenSettings: () => void;
}) {
  const [passphrase, setPassphrase] = useState("");
  const [confirm, setConfirm] = useState("");
  const [visible, setVisible] = useState(false);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (mode === "create") onCreate(passphrase, confirm);
    else onUnlock(passphrase);
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-lg flex-col px-5 py-6">
      <header className="flex items-start justify-between gap-3">
        <Wordmark>
          <p className="mt-2 max-w-xs text-sm leading-5 text-muted">A private assistant that stays on this device.</p>
        </Wordmark>
        <div className="flex items-center gap-2">
          <Seal state={net} onClick={onOpenMonitor} />
          <Button variant="ghost" size="icon" aria-label="Settings" data-testid="open-settings" onClick={onOpenSettings}>
            <Gear />
          </Button>
        </div>
      </header>

      <form onSubmit={submit} className="mt-12 flex flex-1 flex-col">
        <h1 className="font-serif text-4xl leading-tight">
          {mode === "create" ? "Create a passphrase" : "Unlock this device"}
        </h1>
        <p className="mt-3 text-sm leading-6 text-muted">
          {mode === "create"
            ? "It encrypts chats in this browser. Shadow does not store it. If you forget it, wipe the app and start over."
            : "Shadow locks when you reload. The passphrase never leaves this page."}
        </p>
        <label className="mt-8 text-sm text-muted" htmlFor="passphrase">
          Passphrase
        </label>
        <Input
          id="passphrase"
          data-testid="passphrase"
          className="mt-2"
          type={visible ? "text" : "password"}
          autoComplete={mode === "create" ? "new-password" : "current-password"}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          value={passphrase}
          onChange={(event) => setPassphrase(event.target.value)}
          minLength={mode === "create" ? 8 : undefined}
          required
        />
        {mode === "create" ? (
          <>
            <label className="mt-4 text-sm text-muted" htmlFor="confirm">
              Confirm passphrase
            </label>
            <Input
              id="confirm"
              data-testid="passphrase-confirm"
              className="mt-2"
              type={visible ? "text" : "password"}
              autoComplete="new-password"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
              required
            />
          </>
        ) : null}
        <button type="button" className="mt-3 self-start text-sm text-faint underline" onClick={() => setVisible((value) => !value)}>
          {visible ? "Hide passphrase" : "Show passphrase"}
        </button>
        {error ? (
          <p role="alert" data-testid="vault-error" className="mt-4 text-sm text-danger">
            {error}
          </p>
        ) : null}
        <Button className="mt-6" type="submit" data-testid={mode === "create" ? "create-vault" : "unlock"} disabled={busy}>
          {busy ? "Working…" : mode === "create" ? "Create vault" : "Unlock"}
        </Button>
        <p className="mt-auto pt-8 text-sm text-faint" data-testid="model-line">
          {model.phase === "ready"
            ? `${model.label} is ready · ${model.backend}`
            : model.phase === "error"
              ? model.error
              : model.detail}
          {model.progress != null && model.phase === "loading" ? ` · ${Math.round(model.progress)}%` : ""}
        </p>
      </form>
    </main>
  );
}

function Gear() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M12 3.5v2.2M12 18.3v2.2M4.9 6.2l1.6 1.6M17.5 16.2l1.6 1.6M3.5 12h2.2M18.3 12h2.2M4.9 17.8l1.6-1.6M17.5 7.8l1.6-1.6"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}
