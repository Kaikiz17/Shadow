import { expect, test, type Page } from "@playwright/test";

const PASSPHRASE = "shadow-test-pass";
const PHOTO = "tests/e2e/fixtures/aurora17.jpg";

async function createVault(page: Page, passphrase = PASSPHRASE) {
  await page.getByTestId("create-vault").waitFor();
  await page.getByTestId("passphrase").fill(passphrase);
  await page.getByTestId("passphrase-confirm").fill(passphrase);
  await page.getByTestId("create-vault").click();
  await page.getByTestId("composer").waitFor();
}

async function waitForCreateScreen(page: Page, timeout = 15_000) {
  await page.getByTestId("create-vault").waitFor({ timeout });
  await expect(page.getByText("Opening the vault…")).toHaveCount(0);
}

async function wipeFromChat(page: Page): Promise<number> {
  await page.getByTestId("open-settings").click();
  await page.getByTestId("wipe").click();
  const started = Date.now();
  await page.getByTestId("wipe-confirm").click();
  await waitForCreateScreen(page);
  return Date.now() - started;
}

async function sendAndWait(page: Page, text: string, timeout = 60_000) {
  await expect(page.getByTestId("model-name")).toHaveText("Shadow", { timeout: 20_000 });
  await page.getByTestId("composer").fill(text);
  await page.getByTestId("send").click();
  await expect(page.getByTestId("assistant-message").last().getByTestId("receipt")).toBeVisible({ timeout });
  await expect(page.getByTestId("typing")).toHaveCount(0);
  const reply = await page.getByTestId("assistant-message").last().innerText();
  expect(reply.replace(/^Shadow\s*/, "").trim()).toMatch(/\w{2,}/);
  return reply;
}

async function ensureCreateScreen(page: Page) {
  await page.goto("/");
  const create = page.getByTestId("create-vault");
  const unlock = page.getByTestId("unlock");
  await create.or(unlock).or(page.getByTestId("composer")).waitFor();
  if (await page.getByTestId("composer").isVisible().catch(() => false)) {
    await wipeFromChat(page);
    return;
  }
  if (await unlock.isVisible().catch(() => false)) {
    await page.getByTestId("forgot").click();
    await page.getByTestId("forgot-confirm").click();
    await waitForCreateScreen(page);
  }
}

async function cycle(page: Page, viewport: { width: number; height: number }, label: string) {
  await page.setViewportSize(viewport);
  await ensureCreateScreen(page);
  await createVault(page);
  const reply = await sendAndWait(page, `Reply with one short sentence that includes the word ${label}.`);
  expect(reply.toLowerCase()).toContain(label.toLowerCase());
  await page.getByTestId("image-input").setInputFiles(PHOTO);
  await expect(page.getByTestId("pending-attachment").locator("img")).toBeVisible();
  const photo = await sendAndWait(page, "What's in this picture? Name any text you can read.", 90_000);
  expect(photo).toMatch(/aurora[- ]?17/i);
  const wipeMs = await wipeFromChat(page);
  expect(wipeMs, `wipe ${label}`).toBeLessThan(4_000);
  await createVault(page, `${PASSPHRASE}-2`);
  await sendAndWait(page, "Reply with one short sentence saying hello again.");
  return wipeMs;
}

test("vault wipe cycle is fast on desktop and mobile, repeated 5 times", async ({ page }) => {
  test.setTimeout(420_000);
  const times: number[] = [];
  for (let i = 0; i < 5; i++) {
    times.push(await cycle(page, { width: 1280, height: 800 }, `desk${i + 1}`));
  }
  for (let i = 0; i < 5; i++) {
    times.push(await cycle(page, { width: 390, height: 844 }, `mob${i + 1}`));
  }
  const report = times.map((ms, i) => `${i + 1}:${ms}ms`).join(" ");
  console.log(`WIPE_TIMES ${report} max=${Math.max(...times)}ms avg=${Math.round(times.reduce((a, b) => a + b, 0) / times.length)}ms`);
  expect(Math.max(...times)).toBeLessThan(4_000);
});

test("wrong passphrase is rejected, then the right one unlocks", async ({ page }) => {
  await page.goto("/");
  await createVault(page);
  await page.getByRole("button", { name: "Lock" }).click();
  await page.getByTestId("unlock").waitFor();
  await page.getByTestId("passphrase").fill("definitely-wrong-pass");
  await page.getByTestId("unlock").click();
  await expect(page.getByTestId("vault-error")).toContainText("does not unlock");
  await page.getByTestId("passphrase").fill(PASSPHRASE);
  await page.getByTestId("unlock").click();
  await page.getByTestId("composer").waitFor();
});

test("wipe during an in-flight reply returns to a fresh vault", async ({ page }) => {
  await page.goto("/");
  await createVault(page);
  await expect(page.getByTestId("model-name")).toHaveText("Shadow", { timeout: 20_000 });
  await page.getByTestId("composer").fill("Write a long paragraph about the night sky.");
  await page.getByTestId("send").click();
  await expect(page.getByTestId("assistant-message").last()).toBeVisible({ timeout: 20_000 });
  const wipeMs = await wipeFromChat(page);
  console.log(`WIPE_INFLIGHT ${wipeMs}ms`);
  expect(wipeMs).toBeLessThan(4_000);
  await createVault(page);
  await sendAndWait(page, "Reply with one short sentence saying recovered.");
});

test("wipe with two tabs open recovers both to a fresh vault", async ({ page, context }) => {
  await page.goto("/");
  await createVault(page);
  const other = await context.newPage();
  await other.goto("/");
  await other.getByTestId("unlock").or(other.getByTestId("composer")).waitFor();
  const wipeMs = await wipeFromChat(page);
  console.log(`WIPE_TWO_TABS ${wipeMs}ms`);
  expect(wipeMs).toBeLessThan(4_000);
  await waitForCreateScreen(other, 15_000);
  await other.close();
  await createVault(page);
  await sendAndWait(page, "Reply with one short sentence saying both tabs recovered.");
});
