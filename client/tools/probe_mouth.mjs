#!/usr/bin/env node
// Пробник: доходит ли визема до рига во время живой озвучки.
//   node tools/probe_mouth.mjs
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 900, height: 1000 } });
const logs = [];
page.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => logs.push(`[pageerror] ${e}`));
await page.goto("http://localhost:5173/", { waitUntil: "domcontentloaded" });
await page.waitForSelector("canvas", { timeout: 30000 });
await page.waitForTimeout(2500);

await page.fill('input[aria-label="Сообщение"]', "скажи два слова");
await page.press('input[aria-label="Сообщение"]', "Enter");

const samples = [];
for (let i = 0; i < 60; i++) {
  const s = await page.evaluate(() => {
    const r = window.faceRig;
    return {
      phase: window.faceAgent?.phase?.(),
      mouth: r?.mouth ? +r.mouth.open.toFixed(2) : null,
      zOpen: r?.zCur ? +r.zCur[0].toFixed(2) : null,
      fOpen: r?.bank && r.cur != null ? +r.bank.zs[r.cur * r.bank.dims.length].toFixed(2) : null,
      t: r ? +r.time.toFixed(1) : null,
    };
  });
  samples.push(`${s.t}|${s.phase}|m=${s.mouth}|z=${s.zOpen}|f=${s.fOpen}`);
  await page.waitForTimeout(400);
}
console.log(samples.join("\n"));
console.log("--- console ---");
console.log(logs.slice(-15).join("\n"));
await browser.close();
