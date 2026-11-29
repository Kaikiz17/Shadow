import { expect, test, type Page } from "@playwright/test";

const PASSPHRASE = "shadow-test-pass";

const FORBIDDEN =
  /\b(cloud|server|GPU|on-device|Smart|Lite|Vast|Mistral|Qwen|WebGPU|WASM|llama|tok\/s)\b/i;

async function visibleText(page: Page): Promise<string> {
  return page.locator("body").innerText();
}

async function createVault(page: Page) {
  await page.getByTestId("create-vault").waitFor();
  await page.getByTestId("passphrase").fill(PASSPHRASE);
  await page.getByTestId("passphrase-confirm").fill(PASSPHRASE);
  await page.getByTestId("create-vault").click();
  await page.getByTestId("composer").waitFor();
}

test("default UI is a quiet private assistant, with no model download", async ({ page }) => {
  const onnx: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes(".onnx")) onnx.push(request.url());
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });

  const response = await page.goto("/");
  expect(response?.headers()["content-security-policy"] ?? "").toContain("connect-src 'self'");
  const meta = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content");
  expect(meta).toContain("connect-src 'self'");
  expect(meta).toContain("https://*.trycloudflare.com");

  await page.getByTestId("create-vault").waitFor();
  await expect(page.getByTestId("seal")).toContainText("0 bytes sent");
  await expect(page.getByTestId("mode-switch")).toHaveCount(0);
  expect(await visibleText(page)).not.toMatch(FORBIDDEN);

  await createVault(page);

  await expect(page.getByTestId("mode-switch")).toHaveCount(0);
  await expect(page.getByTestId("composer")).toBeVisible();
  await expect(page.getByTestId("send")).toBeVisible();
  expect(await visibleText(page)).not.toMatch(FORBIDDEN);

  await page.getByTestId("open-settings").click();
  await expect(page.getByTestId("model-smart")).toHaveCount(0);
  await expect(page.getByTestId("model-fast")).toHaveCount(0);
  expect(await visibleText(page)).not.toMatch(FORBIDDEN);
  await page.keyboard.press("Escape");

  await page.getByTestId("seal").click();
  await page.getByTestId("leak-test").click();
  await expect(page.getByTestId("leak-result")).toContainText("Blocked");
  await expect(page.getByTestId("leak-result")).not.toContainText("Left the browser");
  expect(await page.getByText("Blocked", { exact: true }).count()).toBeGreaterThanOrEqual(3);
  await page.keyboard.press("Escape");

  await page.waitForTimeout(1500);
  expect(onnx, "default UI must not download on-device weights").toEqual([]);
  expect(errors.filter((line) => !/Failed to load resource|net::ERR|blocked by CORS policy|Content Security Policy|Refused to connect|Fetch API cannot load/.test(line))).toEqual([]);

  await page.getByTestId("open-settings").click();
  await page.getByTestId("wipe").click();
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
});

test("asleep state is quiet on desktop and mobile", async ({ page }) => {
  await page.route("**/cloud.json**", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ url: "", until: 0 }) });
  });
  await page.goto("/");
  await createVault(page);
  await expect(page.getByTestId("asleep-state")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("model-name")).toContainText("Shadow is waking up — one moment");
  expect(await visibleText(page)).not.toMatch(FORBIDDEN);
  await page.screenshot({ path: "/workspace/shadow-shots/asleep-desktop.png", fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("open-chats")).toBeVisible();
  await expect(page.getByTestId("asleep-state")).toBeVisible();
  await expect(page.getByTestId("composer")).toBeVisible();
  await expect(page.getByTestId("seal")).toBeVisible();
  await page.screenshot({ path: "/workspace/shadow-shots/asleep-mobile.png", fullPage: true });
});

test("local flag reveals the hidden on-device switch, not the default UI", async ({ page }) => {
  await page.goto("/?local=1");
  await createVault(page);
  await expect(page.getByTestId("mode-switch")).toBeVisible();
  await page.getByTestId("open-settings").click();
  await expect(page.getByTestId("model-smart")).toBeVisible();
  await expect(page.getByTestId("model-fast")).toBeVisible();
});

test("encrypted reply from the live instance, desktop and mobile", async ({ page, baseURL }) => {
  test.skip(!baseURL?.includes("kaikiz17.github.io"), "Live instance CORS allows only the GitHub Pages origin");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await createVault(page);
  await expect(page.getByTestId("model-name")).toHaveText("Shadow", { timeout: 20_000 });
  await expect(page.getByTestId("status-line")).toContainText("Encrypted · not stored");
  await page.getByTestId("composer").fill("Reply with one short sentence saying hello.");
  await page.getByTestId("send").click();
  await expect
    .poll(
      async () => {
        const text = await page.getByTestId("assistant-message").last().innerText();
        return text.replace(/^Shadow\s*/, "").replace(/^…/, "").trim();
      },
      { timeout: 60_000 },
    )
    .toMatch(/\w{2,}/);
  const reply = await page.getByTestId("assistant-message").last().innerText();
  expect(reply).not.toMatch(/waking up|try again shortly|nothing to add/i);
  await expect(page.getByTestId("receipt")).toContainText("Encrypted · not stored");
  await page.getByTestId("receipt").click();
  await expect(page.getByTestId("receipt-detail")).toContainText("encrypted");
  expect(await page.getByTestId("receipt-detail").innerText()).not.toMatch(/AES|GCM|server|ciphertext|GPU/i);
  await expect(page.getByTestId("seal")).toContainText("Encrypted · not stored");
  expect(await visibleText(page)).not.toMatch(FORBIDDEN);
  await page.screenshot({ path: "/workspace/shadow-shots/reply-desktop.png", fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("open-chats")).toBeVisible();
  await expect(page.getByTestId("assistant-message").last()).toBeVisible();
  await expect(page.getByTestId("seal")).toBeVisible();
  await page.screenshot({ path: "/workspace/shadow-shots/reply-mobile.png", fullPage: true });

  const pageErrors = errors.filter((line) => !/Failed to load resource|net::ERR|blocked by CORS policy|Content Security Policy|Refused to connect/.test(line));
  expect(pageErrors).toEqual([]);
});

test("image attach shows a thumbnail and the privacy note, desktop and mobile", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  await page.goto("/");
  await createVault(page);

  await expect(page.getByTestId("attach-image")).toBeVisible();
  await expect(page.getByTestId("attach")).toBeVisible();
  await page.getByTestId("image-input").setInputFiles("tests/e2e/fixtures/aurora17.jpg");
  await expect(page.getByTestId("pending-attachment")).toBeVisible();
  await expect(page.getByTestId("attachment-chip")).toContainText(/aurora17/i);
  await expect(page.getByTestId("pending-attachment").locator("img")).toBeVisible();
  await expect(page.getByText("This photo is sent encrypted, and is not stored.")).toBeVisible();
  expect(await visibleText(page)).not.toMatch(FORBIDDEN);
  await page.screenshot({ path: "/workspace/shadow-shots/attach-desktop.png", fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("attach-image")).toBeVisible();
  await expect(page.getByTestId("pending-attachment").locator("img")).toBeVisible();
  await expect(page.getByTestId("composer")).toBeVisible();
  await page.screenshot({ path: "/workspace/shadow-shots/attach-mobile.png", fullPage: true });

  const pageErrors = errors.filter((line) => !/Failed to load resource|net::ERR|blocked by CORS policy|Content Security Policy|Refused to connect|Fetch API cannot load/.test(line));
  expect(pageErrors).toEqual([]);
});

test("live vision: upload a photo and ask what is in it", async ({ page, baseURL }) => {
  const livePages = Boolean(baseURL?.includes("kaikiz17.github.io"));
  const liveLocal = process.env.SHADOW_LIVE_IMAGE === "1";
  test.skip(!livePages && !liveLocal, "Live vision needs the GitHub Pages origin or SHADOW_LIVE_IMAGE=1");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(livePages ? "/Shadow/" : "/");
  await createVault(page);
  await expect(page.getByTestId("model-name")).toHaveText("Shadow", { timeout: 20_000 });
  await page.getByTestId("image-input").setInputFiles("tests/e2e/fixtures/aurora17.jpg");
  await expect(page.getByTestId("pending-attachment").locator("img")).toBeVisible();
  await page.getByTestId("composer").fill("What's in this picture? Describe the colors, shapes, and any text you can read.");
  await page.getByTestId("send").click();
  await expect(page.getByTestId("receipt")).toBeVisible({ timeout: 90_000 });
  await expect(page.getByTestId("typing")).toHaveCount(0);
  const reply = await page.getByTestId("assistant-message").last().innerText();
  expect(reply).toMatch(/aurora[- ]?17/i);
  expect(reply).toMatch(/yellow/i);
  expect(reply).toMatch(/blue/i);
  await expect(page.getByTestId("user-message").last().getByTestId("attachment-chip").locator("img")).toBeVisible();
  await expect(page.getByTestId("receipt")).toContainText("Encrypted · not stored");
  expect(await visibleText(page)).not.toMatch(FORBIDDEN);
  await page.screenshot({ path: "/workspace/shadow-shots/live-image-desktop.png", fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("assistant-message").last()).toBeVisible();
  await page.screenshot({ path: "/workspace/shadow-shots/live-image-mobile.png", fullPage: true });

  const pageErrors = errors.filter((line) => !/Failed to load resource|net::ERR|blocked by CORS policy|Content Security Policy|Refused to connect/.test(line));
  expect(pageErrors).toEqual([]);
});
