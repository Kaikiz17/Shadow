import { expect, test } from "@playwright/test";

const PASSPHRASE = "shadow-test-pass";

test("chat, leak test, self-destruct, offline, and wipe", async ({ page, context }) => {
  const response = await page.goto("/");
  expect(response?.headers()["content-security-policy"] ?? "").toContain("connect-src 'self'");
  const meta = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content");
  expect(meta).toContain("connect-src 'self'");
  expect(meta).not.toContain("https:");

  await page.getByTestId("create-vault").waitFor();
  await expect(page.getByTestId("seal")).toContainText("0 bytes sent");
  await page.getByTestId("passphrase").fill(PASSPHRASE);
  await page.getByTestId("passphrase-confirm").fill(PASSPHRASE);
  await page.getByTestId("create-vault").click();
  await page.getByTestId("composer").waitFor();

  await page.getByTestId("seal").click();
  await page.getByTestId("leak-test").click();
  await expect(page.getByTestId("leak-result")).toContainText("Blocked");
  await expect(page.getByTestId("leak-result")).not.toContainText("Left the browser");
  expect(await page.getByText("Blocked", { exact: true }).count()).toBeGreaterThanOrEqual(3);
  await expect(page.getByTestId("bytes-sent")).toHaveText("0 bytes sent");
  await page.keyboard.press("Escape");

  await page.getByTestId("ttl").selectOption("30s");
  await expect(page.getByTestId("stats")).toContainText(/WebGPU|WASM/);
  await expect(page.getByTestId("tombstone")).toBeVisible();
  await expect(page.getByTestId("seal")).toContainText("0 bytes sent");

  await page.getByTestId("new-chat").click();
  await page.getByTestId("composer").fill("Say hello in a few words.");
  await page.getByTestId("send").click();
  await expect
    .poll(
      async () => {
        const text = await page.getByTestId("assistant-message").last().innerText();
        return text.replace(/^Shadow\s*/, "").replace(/^…/, "").trim();
      },
      { timeout: 180_000 },
    )
    .toMatch(/\w{2,}/);
  const reply = await page.getByTestId("assistant-message").last().innerText();
  expect(reply).not.toMatch(/reply stopped|empty reply/i);
  const sent = await page.evaluate(() => window.shadowNet.getState().bytesSent);
  expect(sent).toBe(0);
  const external = await page.evaluate(() => window.shadowNet.getState().externalSucceeded);
  expect(external).toBe(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("open-chats")).toBeVisible();
  await expect(page.getByTestId("composer")).toBeVisible();
  await expect(page.getByTestId("seal")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.waitForFunction(async () => {
    const cache = await caches.open("shadow-models");
    const keys = await cache.keys();
    return keys.some((key) => key.url.includes(".onnx"));
  });

  await context.setOffline(true);
  await page.reload();
  await page.getByTestId("passphrase").fill(PASSPHRASE);
  await page.getByTestId("unlock").click();
  await expect(page.getByTestId("stats")).toContainText(/WebGPU|WASM/);
  expect(await page.evaluate(() => navigator.onLine)).toBe(false);
  await page.getByTestId("composer").fill("Reply with one short sentence.");
  await page.getByTestId("send").click();
  await expect
    .poll(async () => {
      const text = await page.getByTestId("assistant-message").last().innerText();
      return text.replace(/^Shadow\s*/, "").replace(/^…/, "").trim();
    }, { timeout: 180_000 })
    .toMatch(/\w{2,}/);
  expect(await page.evaluate(() => window.shadowNet.getState().bytesSent)).toBe(0);

  await context.setOffline(false);
  await page.evaluate(async () => {
    const cache = await caches.open("shadow-models");
    await cache.put("/__shadow_wipe_sentinel__", new Response("1"));
  });
  await page.getByTestId("open-settings").click();
  await page.getByTestId("wipe").click();
  const redownload = page.waitForResponse((res) => res.url().includes(".onnx") && res.status() === 200);
  await page.getByTestId("wipe-confirm").click();
  await page.getByTestId("create-vault").waitFor();
  const gone = await page.evaluate(async () => {
    const request = indexedDB.open("shadow");
    const db: IDBDatabase = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (!db.objectStoreNames.contains("meta")) return false;
    return await new Promise((resolve) => {
      const get = db.transaction("meta", "readonly").objectStore("meta").get("vault");
      get.onsuccess = () => resolve(Boolean(get.result));
    });
  });
  expect(gone).toBe(false);
  const sentinel = await page.evaluate(async () => {
    const cache = await caches.open("shadow-models");
    return Boolean(await cache.match("/__shadow_wipe_sentinel__"));
  });
  expect(sentinel).toBe(false);
  const fetched = await redownload;
  expect(fetched.ok()).toBe(true);
  // A second service-worker claim can serve the file the new page just stored,
  // so the final document's transferSize is not a reliable "came from the network" signal.
  expect(fetched.status()).toBe(200);
});
