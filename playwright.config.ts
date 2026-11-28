import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 420_000,
  expect: { timeout: 120_000 },
  fullyParallel: false,
  workers: 1,
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://127.0.0.1:47291",
    headless: true,
  },
  webServer: {
    command: "npm run preview -- --host 127.0.0.1 --port 47291 --strictPort",
    url: "http://127.0.0.1:47291",
    reuseExistingServer: true,
    timeout: 180_000,
  },
});
