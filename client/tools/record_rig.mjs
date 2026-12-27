#!/usr/bin/env node
// Одноразовая запись рига для замера: реальный диалог в окне браузера → webm.
//   node tools/record_rig.mjs [секунд на реплику]
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const OUT = process.env.REC_OUT || join(process.env.TEMP || "/tmp", "rig-record");
const PER_TURN = Number(process.argv[2] || 45);
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ channel: "chrome" });
const context = await browser.newContext({
  viewport: { width: 900, height: 1000 },
  recordVideo: { dir: OUT, size: { width: 900, height: 1000 } },
});
const page = await context.newPage();
await page.goto("http://localhost:5173/", { waitUntil: "domcontentloaded" });
await page.waitForSelector("canvas", { timeout: 30000 });
await page.waitForTimeout(2500);

const box = await page.locator("canvas").boundingBox();
console.log("CANVAS " + JSON.stringify(box));

const ask = async (text) => {
  await page.fill('input[aria-label="Сообщение"]', text);
  await page.press('input[aria-label="Сообщение"]', "Enter");
};

await ask("расскажи короткую шутку про космос");
await page.waitForTimeout(PER_TURN * 1000);
await ask("а теперь объясни, что такое гравитация, двумя предложениями");
await page.waitForTimeout(PER_TURN * 1000);

await context.close();
await browser.close();
console.log("VIDEO " + OUT);