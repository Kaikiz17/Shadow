import { closeDatabase, deleteDatabase, disableDatabase, persistDbPointer } from "./db";
import { cancelGeneration } from "./engine";

const WIPE_BUDGET_MS = 1_800;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function homeUrl(): string {
  return new URL(import.meta.env.BASE_URL || "/", location.href).href;
}

function clearWebStorage(): void {
  try {
    localStorage.clear();
  } catch {
    /* private mode */
  }
  try {
    sessionStorage.clear();
  } catch {
    /* private mode */
  }
}

/** Model and precache deletes can hang on a phone. Never block the UI on them. */
function deleteCachesInBackground(): void {
  if (!("caches" in window)) return;
  void caches
    .keys()
    .then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
    .catch(() => undefined);
}

async function unregisterWorkers(ms: number): Promise<void> {
  if (!("serviceWorker" in navigator) || ms <= 0) return;
  const work = navigator.serviceWorker
    .getRegistrations()
    .then((registrations) => Promise.all(registrations.map((registration) => registration.unregister())));
  await Promise.race([work, sleep(ms)]);
}

export async function clearSiteData(): Promise<void> {
  cancelGeneration();
  disableDatabase();
  try {
    await deleteDatabase();
  } catch {
    await closeDatabase().catch(() => undefined);
  }
  clearWebStorage();
  persistDbPointer();
  deleteCachesInBackground();
  try {
    await unregisterWorkers(400);
  } catch {
    /* still reload */
  }
}

export async function wipeAndReload(): Promise<void> {
  const deadline = Date.now() + WIPE_BUDGET_MS;
  const remaining = () => Math.max(0, deadline - Date.now());
  cancelGeneration();
  disableDatabase();
  try {
    await Promise.race([deleteDatabase(), sleep(Math.max(200, remaining() - 200))]);
  } catch {
    await closeDatabase().catch(() => undefined);
  }
  clearWebStorage();
  persistDbPointer();
  deleteCachesInBackground();
  try {
    await unregisterWorkers(Math.min(400, remaining()));
  } catch {
    /* still reload */
  }
  location.replace(homeUrl());
}
