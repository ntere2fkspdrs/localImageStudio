import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

// The real ima2 server and the built studio (run `npm run build:server` at the repo root and `npm run build`
// here first). Only fal is replaced, inside the server process: no key and no spend.
const PORT = 8811;
process.env.MINI_TEST_DIR ??= mkdtempSync(join(tmpdir(), "mini-"));
const dir = process.env.MINI_TEST_DIR;

export default defineConfig({
  testDir: "e2e",
  timeout: 40_000,
  expect: { timeout: 10_000 },
  workers: 1,
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"], baseURL: `http://127.0.0.1:${PORT}`, viewport: { width: 1440, height: 900 }, permissions: ["clipboard-read", "clipboard-write"],
    ...(process.env.CHROME ? { launchOptions: { executablePath: process.env.CHROME } } : {}),
  },
  webServer: {
    command: "node --import ./studios/mini/scripts/pretend-fal.mjs server.js",
    cwd: "../..",
    env: { FAL_LOG: join(dir, "fal.log"), FAL_KEY: "test", IMA2_CONFIG_DIR: join(dir, "data"), IMA2_PORT: String(PORT), IMA2_DEFAULT_UI: "mini", NODE_ENV: "test" },
    url: `http://127.0.0.1:${PORT}/api/media/catalog`,
    reuseExistingServer: false,
  },
});
