import { defineConfig, devices } from "@playwright/test";

/** Screenshots for the visual pass. Point BASE_URL at a running app. */
export default defineConfig({
  testDir: "./tests/e2e",
  outputDir: "./test-results",
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: process.env.BASE_URL ?? "http://localhost:3100",
    trace: "off",
    // What the owner's phone has, so date fields and formats look as they do there.
    locale: "pt-BR",
    timezoneId: "America/Sao_Paulo",
    // Headless Linux snaps letters to whole pixels by default, which spaces text unevenly in screenshots.
    // The language flag is what date fields follow, so they read dd/mm/aaaa as they do on the owner's phone.
    launchOptions: { args: ["--font-render-hinting=none", "--lang=pt-BR"] },
  },
  projects: [
    { name: "phone-light", use: { ...devices["Pixel 7"], colorScheme: "light" } },
    { name: "phone-dark", use: { ...devices["Pixel 7"], colorScheme: "dark" } },
    { name: "desktop-light", use: { viewport: { width: 1280, height: 800 }, colorScheme: "light" } },
    { name: "desktop-dark", use: { viewport: { width: 1280, height: 800 }, colorScheme: "dark" } },
  ],
});
