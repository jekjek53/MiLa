#!/usr/bin/env node
// Повторный визит: сколько кадров банка берётся из кэша браузера, а сколько — по сети.
// Один контекст, две загрузки страницы (как второй запуск Edge на той же машине).
//   CHANNEL=msedge node tools/probe_revisit.mjs
import { chromium } from "playwright";

const CHANNEL = process.env.CHANNEL || undefined;
const APP = process.env.APP_URL || "http://localhost:5173/";
const browser = await chromium.launch({ channel: CHANNEL });
const ctx = await browser.newContext({ viewport: { width: 900, height: 1000 } });
const page = await ctx.newPage();
// без page.route: перехват отключает дисковый кэш Chromium и искажает замер визита

// кадр из кэша браузера: transferSize 0 при ненулевом decodedBodySize
async function visit(label) {
  await page.goto(APP, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("canvas", { timeout: 30000 });
  await page.waitForTimeout(3000);
  const c = await page.evaluate(() => {
    const e = performance.getEntriesByType("resource").filter((x) => x.name.includes("/bank/mila/") && x.name.endsWith(".webp"));
    const cache = e.filter((x) => x.transferSize === 0 && x.decodedBodySize > 0).length;
    return { total: e.length, cache, network: e.length - cache };
  });
  console.log(`${label}: кадров ${c.total}, из кэша ${c.cache}, по сети ${c.network}`);
}
await visit("первый визит");
await visit("повторный визит");
await browser.close();
