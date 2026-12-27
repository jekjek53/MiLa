#!/usr/bin/env node
// Замер амплитуды: прогоняем риг через синтетическую речь и сохраняем кадры
// канваса, чтобы посчитать те же метрики, что и в банке (measure_motion.py).
//
//   node tools/capture_rig.mjs [длительность, c] [куда писать]
//
// Нужен dev-сервер: SMOKE_URL (по умолчанию http://localhost:5199).
// Каждый шаг — отдельный evaluate: toDataURL на 896x1200 занимает поток
// настолько плотно, что rAF не успевает перерисовать канвас, и весь прогон
// выходит одним и тем же кадром (проверено: 48/48 md5 совпали).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const URL_BASE = process.env.SMOKE_URL || "http://localhost:5199";
const DUR = Number(process.argv[2] || 6);
const OUT = process.argv[3] || join(process.env.TEMP || "/tmp", "rig-capture");
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 900, height: 1000 } });
await page.goto(URL_BASE, { waitUntil: "domcontentloaded" });
await page.waitForSelector("canvas", { timeout: 30000 });
for (let i = 0; i < 60; i++) {
  if (await page.evaluate(() => window.faceRig?.bank?.frames?.length ?? 0)) break;
  await page.waitForTimeout(500);
}
const frames = await page.evaluate(() => window.faceRig?.bank?.frames?.length ?? 0);
if (!frames) throw new Error("банк кадров не поднялся — нужен dev-сервер с public/bank");
console.log(`банк: ${frames} кадров`);

// Ритм визем как в speech.ts: гласная (рот открыт) чередуется с согласной.
const VOWELS = [1, 0.85, 0.6, 0.95, 0.4, 0.75];
await page.evaluate(() => window.faceRig.setMood("smile"));
const t0 = Date.now();
let k = 0;
let n = 0;
let last = "";
while (Date.now() - t0 < DUR * 1000) {
  const o = k % 2 ? VOWELS[k % VOWELS.length] : 0.15;
  await page.evaluate((m) => window.faceRig.setMouth({
    open: m, wide: 0.1 * (m > 0.9), pucker: 0.2 * (m < 0.5), press: 0, upperLip: 0,
  }), o);
  await page.waitForTimeout(80);
  const data = await page.evaluate(() =>
    window.faceRig.canvas.toDataURL("image/png").split(",")[1]);
  // toDataURL на 896x1200 стоит ~100 мс основного потока: rAF не успевает
  // перерисовать канвас, и dense-запись выдаёт один и тот же кадр. Пишем
  // только отличные снимки — measure_motion.py всё равно считает состояния.
  if (data !== last) {
    last = data;
    writeFileSync(join(OUT, `c${String(n++).padStart(4, "0")}.png`), Buffer.from(data, "base64"));
  }
  k++;
}
await page.evaluate(() => window.faceRig.setMouth(null));
console.log(`уникальных кадров: ${n} из ${k} попыток → ${OUT}`);
await browser.close();
