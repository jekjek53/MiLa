#!/usr/bin/env node
// Диагностика тормозов: FPS рига, перезагрузки страницы, загрузки кадров.
//   node tools/probe_perf.mjs
import { chromium } from "playwright";
import { mockBackend } from "./backend_mock.mjs";

const CHANNEL = process.env.CHANNEL || undefined;
const APP = process.env.APP_URL || "http://localhost:5173/";

const browser = await chromium.launch({ channel: CHANNEL });
const page = await browser.newPage({ viewport: { width: 900, height: 1000 } });
if (!process.env.LIVE_BACKEND) await mockBackend(page);
const logs = [];
page.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => logs.push(`[pageerror] ${e}`));

// считаем реальные навигации документа
let loads = 0;
page.on("load", () => loads++);

await page.goto(APP, { waitUntil: "domcontentloaded" });
await page.waitForSelector("canvas", { timeout: 30000 });
await page.waitForTimeout(3000);

const before = await page.evaluate(() => performance.getEntriesByType("navigation").length);
await page.waitForTimeout(8000);
const after = await page.evaluate(() => performance.getEntriesByType("navigation").length);

const perf = await page.evaluate(async () => {
  const r = window.faceRig;
  if (!r) return { err: "нет faceRig" };
  let frames = 0;
  const t0 = performance.now();
  await new Promise((res) => {
    const cb = () => {
      frames++;
      if (performance.now() - t0 < 2000) requestAnimationFrame(cb);
      else res();
    };
    requestAnimationFrame(cb);
  });
  const fps = +((frames / ((performance.now() - t0) / 1000)).toFixed(1));
  const imgs = performance
    .getEntriesByType("resource")
    .filter((e) => e.name.includes("/bank/") && e.initiatorType === "img");
  const slow = imgs.filter((e) => e.duration > 200);
  // прямой замер времени отрисовки: три тика подряд
  const t1 = performance.now();
  await new Promise((r2) => requestAnimationFrame(() => r2()));
  const frameGap = +(performance.now() - t1).toFixed(1);
  return {
    fps,
    frameGapMs: frameGap,
    bankImgs: imgs.length,
    slowImgs: slow.length,
    cacheSize: r.cache?.size ?? "?",
    cur: r.cur,
    rigTime: +r.time.toFixed(1),
    memMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
    farVotes: r.farVotes ?? "?",
    miss: r.stats?.miss ?? "?",
    blinks: r.stats?.blinkPicks ?? "?",
    nods: r.stats?.nods ?? "?",
  };
});

console.log(`перезагрузок документа за 8 с: ${loads} (nav entries ${before}→${after})`);
console.log(JSON.stringify(perf, null, 2));
console.log("--- console ---");
console.log(logs.slice(-12).join("\n") || "(пусто)");
await browser.close();
