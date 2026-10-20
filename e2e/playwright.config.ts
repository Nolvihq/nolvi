import { defineConfig, devices } from "@playwright/test";

// Infrastructure UAT durable (D-14). Un seul worker : le harness API partage une base unique et un faux mailer.
// Chromium uniquement. Les captures vont dans e2e/artifacts/ (gitignoré) pour le contrôle visuel humain.

const WEB_PORT = 5173;
const TEST_TIMEOUT_MS = 60_000;

export default defineConfig({
  testDir: "./uat",
  testMatch: "**/*.pw.ts",
  outputDir: "./artifacts/test-results",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: TEST_TIMEOUT_MS,
  reporter: [["list"], ["html", { outputFolder: "./artifacts/report", open: "never" }]],
  globalSetup: "./global-setup.ts",
  globalTeardown: "./global-teardown.ts",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: "retain-on-failure",
    screenshot: "on",
    locale: "fr-FR",
    timezoneId: "Europe/Paris",
    // `locale` n'atteint pas le parseur des <input type=number> : sans locale navigateur FR,
    // Chromium Linux (CI) ignore la virgule décimale (« 3,5 » devient « 35 »).
    launchOptions: { args: ["--lang=fr-FR"], env: { ...process.env, LANG: "fr_FR.UTF-8", LANGUAGE: "fr_FR" } },
  },
  projects: [{ name: "chromium" }],
  webServer: {
    command: `pnpm --filter web exec vite --port ${WEB_PORT} --strictPort`,
    url: `http://localhost:${WEB_PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    // Clé publishable factice : getStripe() exige une valeur (jamais une vraie clé).
    env: { VITE_STRIPE_PUBLISHABLE_KEY: "pk_test_uat_not_a_real_key" },
  },
});
