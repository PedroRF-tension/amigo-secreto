/**
 * Renders the image header of the WhatsApp templates from its SVG source. Rerun it after editing the SVG.
 * Usage: npx tsx scripts/render-template-header.mts
 */
import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const SOURCE = "scripts/assets/template-header.svg";
const TARGET = "public/whatsapp/template-header.jpg";

// Meta wants an 8-bit RGB JPEG of at most 5 MB, which Chromium's encoder gives. Its docs name no ratio, so this
// is the 1.91:1 that WhatsApp vendors agree on, at twice the usual 800x418 to stay sharp on a dense screen.
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 836 } });
  await page.setContent(`<!doctype html><style>html,body{margin:0}svg{display:block}</style>${readFileSync(SOURCE, "utf-8")}`);
  await page.screenshot({ path: TARGET, type: "jpeg", quality: 88 });
} finally {
  await browser.close();
}
console.log(`Rendered ${TARGET}`);
