#!/usr/bin/env node
// Пробник рывков: как часто и насколько далеко прыгает выбор кадра при живой речи.
//   node tools/probe_jumps.mjs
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
await page.goto(APP, { waitUntil: "domcontentloaded" });
await page.waitForSelector("canvas", { timeout: 30000 });
await page.waitForTimeout(2500);

await page.fill('input[aria-label="Сообщение"]', "расскажи длинную шутку про космос и гравитацию");
await page.press('input[aria-label="Сообщение"]', "Enter");

const samples = [];
for (let i = 0; i < 400; i++) {
  const s = await page.evaluate(() => {
    const r = window.faceRig;
    if (!r) return null;
    return {
      t: +r.time.toFixed(3),
      cur: r.cur,
      fade: +r.fade.toFixed(2),
      phase: window.faceAgent?.phase?.() ?? "?",
      talking: r.mouth != null,
    };
  });
  if (s) samples.push(s);
  const last = samples[samples.length - 1];
  if (last && last.phase === "idle" && i > 30) break;
  await page.waitForTimeout(40);
}

// анализ: переходы смены cur
const jumps = [];
for (let i = 1; i < samples.length; i++) {
  if (samples[i].cur !== samples[i - 1].cur) {
    jumps.push({
      dt: +(samples[i].t - samples[i - 1].t).toFixed(3),
      step: samples[i].cur - samples[i - 1].cur,
      t: samples[i].t,
      phase: samples[i].phase,
      talking: samples[i].talking,
    });
  }
}
const abs = jumps.map((j) => Math.abs(j.step)).sort((a, b) => a - b);
const pct = (p) => (abs.length ? abs[Math.min(abs.length - 1, Math.floor(p * abs.length))] : 0);
const talkJumps = jumps.filter((j) => j.talking);
const bigTalk = talkJumps.filter((j) => Math.abs(j.step) >= 5);
const dur = samples.length ? samples[samples.length - 1].t - samples[0].t : 0;

console.log(`сэмплов ${samples.length}, окно ${dur.toFixed(1)} с`);
console.log(`переходов ${jumps.length} (${(jumps.length / Math.max(dur, 0.1)).toFixed(1)} / с)`);
console.log(`|step|: med ${pct(0.5)} p75 ${pct(0.75)} p90 ${pct(0.9)} p99 ${pct(0.99)} max ${abs[abs.length - 1] ?? 0}`);
console.log(`во время речи: ${talkJumps.length} переходов, из них |step|>=5: ${bigTalk.length}`);
const dts = jumps.map((j) => j.dt).sort((a, b) => a - b);
console.log(`dt между переходами: med ${dts[Math.floor(dts.length / 2)] ?? 0} min ${dts[0] ?? 0} max ${dts[dts.length - 1] ?? 0}`);
const steps = jumps.map((j) => j.step);
console.log(`по фазам: ${JSON.stringify(jumps.reduce((a, j) => ((a[j.phase] = (a[j.phase] ?? 0) + 1), a), {}))}`);
console.log(`топ прыжков: ${jumps.sort((a, b) => Math.abs(b.step) - Math.abs(a.step)).slice(0, 8).map((j) => `t${j.t}:${j.step}${j.talking ? "*" : ""}`).join(" ")}`);
console.log(`случайные fade-сэмплы: ${samples.filter((_, i) => i % 40 === 0).map((s) => `f${s.fade}`).join(" ")}`);
console.log("--- console ---");
console.log(logs.slice(-8).join("\n"));
await browser.close();
