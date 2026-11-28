import { useEffect, useState } from "react";
import { debugMode, getModelStatus, startModel, subscribeModel, type ModelStatus } from "./lib/engine";
import { useKeyboardInset, useNet, useNow } from "./hooks/useRuntime";
import { useVault } from "./hooks/useVault";
import { ChatScreen } from "./components/ChatScreen";
import { MonitorDialog, SettingsDialog } from "./components/Dialogs";
import { LockScreen } from "./components/LockScreen";
import { DebugPanel } from "./components/DebugPanel";

export function App() {
  const vault = useVault();
  const net = useNet();
  const now = useNow();
  const [model, setModel] = useState<ModelStatus>(() => getModelStatus());
  const [panel, setPanel] = useState<null | "monitor" | "settings">(null);
  useKeyboardInset();

  useEffect(() => subscribeModel(setModel), []);
  useEffect(() => {
    void startModel();
  }, []);

  return (
    <>
      {vault.phase === "boot" ? (
        <main className="grid min-h-dvh place-items-center px-6">
          <p className="font-serif text-3xl">Opening the vault…</p>
        </main>
      ) : null}
      {vault.phase === "create" || vault.phase === "unlock" ? (
        <LockScreen
          mode={vault.phase}
          busy={vault.busy}
          error={vault.error}
          model={model}
          net={net}
          onCreate={(passphrase, confirm) => void vault.createVault(passphrase, confirm)}
          onUnlock={(passphrase) => void vault.unlock(passphrase)}
          onReset={() => void vault.resetVault()}
          onOpenMonitor={() => setPanel("monitor")}
          onOpenSettings={() => setPanel("settings")}
        />
      ) : null}
      {vault.phase === "ready" ? (
        <ChatScreen
          chats={vault.chats}
          active={vault.active}
          messages={vault.messages}
          tombstone={vault.tombstone}
          model={model}
          net={net}
          now={now}
          onOpenMonitor={() => setPanel("monitor")}
          onOpenSettings={() => setPanel("settings")}
          onSelect={vault.selectChat}
          onNew={() => void vault.newChat()}
          onRemove={(id) => void vault.removeChat(id)}
          onTtl={(id, ttl) => void vault.setTtl(id, ttl)}
          onSave={vault.saveMessages}
          onLock={vault.lock}
        />
      ) : null}
      <MonitorDialog open={panel === "monitor"} onOpenChange={(open) => setPanel(open ? "monitor" : null)} net={net} />
      <SettingsDialog open={panel === "settings"} onOpenChange={(open) => setPanel(open ? "settings" : null)} model={model} />
      {debugMode() && <DebugPanel />}
    </>
  );
}
