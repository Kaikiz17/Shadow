import { expect, test, type Page } from "@playwright/test";

const PASSPHRASE = "shadow-test-pass";
const PHOTO = "tests/e2e/fixtures/aurora17.jpg";
const LARGE = "/tmp/phone-large.jpg";

async function openApp(page: Page, baseURL?: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(baseURL?.includes("kaikiz17.github.io") ? "/Shadow/" : "/");
}

async function createVault(page: Page) {
  await page.getByTestId("create-vault").waitFor({ timeout: 20_000 });
  await expect(page.getByText("Opening the vault…")).toHaveCount(0);
  await page.getByTestId("passphrase").fill(PASSPHRASE);
  await page.getByTestId("passphrase-confirm").fill(PASSPHRASE);
  await page.getByTestId("create-vault").click();
  await page.getByTestId("composer").waitFor();
}

async function sendAndWait(page: Page, text: string, timeout = 90_000) {
  await expect(page.getByTestId("model-name")).toHaveText("Shadow", { timeout: 20_000 });
  await page.getByTestId("composer").fill(text);
  await page.getByTestId("send").click();
  await expect(page.getByTestId("assistant-message").last().getByTestId("receipt")).toBeVisible({ timeout });
  await expect(page.getByTestId("typing")).toHaveCount(0);
  const reply = await page.getByTestId("assistant-message").last().innerText();
  expect(reply).not.toMatch(/waking up/i);
  expect(reply.replace(/^Shadow\s*/, "").trim()).toMatch(/\w{2,}/);
  return reply;
}

test("mobile composer has + only, and can attach a photo", async ({ page, baseURL }) => {
  await openApp(page, baseURL);
  await createVault(page);
  await expect(page.getByTestId("attach")).toBeVisible();
  await expect(page.getByTestId("attach-image")).toHaveCount(0);
  await expect(page.locator("form").getByText("📷")).toHaveCount(0);
  await page.getByTestId("file-input").setInputFiles(PHOTO);
  await expect(page.getByTestId("pending-attachment").locator("img")).toBeVisible();
  await expect(page.getByText("This photo is sent encrypted, and is not stored.")).toBeVisible();
});

test("mobile live text and photo replies, including a large phone JPEG", async ({ page, baseURL }) => {
  const live = Boolean(baseURL?.includes("kaikiz17.github.io") || process.env.SHADOW_LIVE_IMAGE === "1");
  test.skip(!live, "Needs a live instance");
  await openApp(page, baseURL);
  await createVault(page);
  const hello = await sendAndWait(page, "Hi");
  expect(hello.toLowerCase()).toMatch(/hi|hello|hey/);
  await page.getByTestId("file-input").setInputFiles(PHOTO);
  await expect(page.getByTestId("pending-attachment").locator("img")).toBeVisible();
  const photo = await sendAndWait(page, "Hey what is this? Name any text you can read.");
  expect(photo).toMatch(/aurora[- ]?17/i);
  await page.getByTestId("file-input").setInputFiles(LARGE);
  await expect(page.getByTestId("pending-attachment").locator("img")).toBeVisible({ timeout: 20_000 });
  const large = await sendAndWait(page, "What's in this picture? Name any text you can read.");
  expect(large).toMatch(/aurora[- ]?17/i);
});

test("a stale cached cloud.json does not make a live server look asleep", async ({ page, context, baseURL }) => {
  const live = Boolean(baseURL?.includes("kaikiz17.github.io") || process.env.SHADOW_LIVE_IMAGE === "1");
  test.skip(!live, "Needs a live instance");
  await openApp(page, baseURL);
  await page.waitForTimeout(500);
  await page.evaluate(async () => {
    const stale = new Response(JSON.stringify({ url: "https://expired-old-tunnel.trycloudflare.com", until: Date.now() + 86_400_000 }), {
      headers: { "Content-Type": "application/json" },
    });
    const paths = ["/cloud.json", "/Shadow/cloud.json"];
    const names = await caches.keys();
    for (const name of names) {
      const cache = await caches.open(name);
      for (const path of paths) {
        await cache.put(path, stale.clone());
        await cache.put(`${path}?t=1`, stale.clone());
      }
    }
  });
  await page.reload();
  await createVault(page);
  const reply = await sendAndWait(page, "Hi");
  expect(reply).not.toMatch(/waking up/i);
});
