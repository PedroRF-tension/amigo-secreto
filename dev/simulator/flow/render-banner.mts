/**
 * Renders the Flow's banner from its SVG source with Playwright's Chromium, then embeds it in flow.json, the
 * one file Meta receives. Rerun it after changing the SVG. A test fails if the two ever disagree.
 *
 *   npx tsx dev/simulator/flow/render-banner.mts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const ASSETS = new URL("../../../src/whatsapp/flow/assets/", import.meta.url);
const SOURCE = fileURLToPath(new URL("banner.svg", ASSETS));
const OUTPUT = fileURLToPath(new URL("banner.jpg", ASSETS));
const FLOW = fileURLToPath(new URL("../../../src/whatsapp/flow/flow.json", import.meta.url));

const WIDTH = 1200;
const HEIGHT = 500;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
await page.setContent(`<!doctype html><body style="margin:0">${readFileSync(SOURCE, "utf-8")}</body>`);
const image = await page.screenshot({ path: OUTPUT, type: "jpeg", quality: 84 });
await browser.close();

// Only the `src` values change, so the rest of the file keeps its layout and its diff stays readable.
const flow = readFileSync(FLOW, "utf-8");
const base64 = image.toString("base64");
const updated = flow.replace(/("src": ")[^"]*"/g, `$1${base64}"`);
writeFileSync(FLOW, updated);

const embedded = updated.split(base64).length - 1;
console.log(`banner.jpg: ${(image.length / 1024).toFixed(1)} KB, embedded in ${embedded} screens of flow.json`);
