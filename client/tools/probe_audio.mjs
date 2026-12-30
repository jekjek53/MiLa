#!/usr/bin/env node
// Диагностика «нет звука озвучки»: текстовый ввод (без микрофона), /api/chat и
// /api/tts подменяются заглушками (WAV-тон, без генераций), фиксируем каждый
// вызов HTMLMediaElement.play(): успех, отказ (имя ошибки) и то, дошло ли
// до ended. Браузер: CHANNEL=msedge|chrome, иначе встроенный chromium.
//   node tools/probe_audio.mjs            (NOGESTURE=1 — без жеста; FORCE_REJECT=1 — блок до тапа)
import { chromium } from "playwright";

const URL = process.env.APP_URL || "http://127.0.0.1:5173/";
const CHANNEL = process.env.CHANNEL || undefined;
const WAIT_MS = Number(process.env.WAIT_MS || 12000);

/** WAV: 16 бит, моно, 22050 Гц, тон 440 Гц — тот же формат, что у Supertonic. */
function toneWav(seconds = 1.5, rate = 22050) {
  const n = Math.floor(seconds * rate);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 0.3 * 32767);
    buf.writeInt16LE(v, 44 + i * 2);
  }
  return buf;
}
const WAV = toneWav();

const browser = await chromium.launch({ channel: CHANNEL, args: ["--no-sandbox"] });
const ctx = await browser.newContext({ viewport: { width: 900, height: 1000 } });
const page = await ctx.newPage();
const logs = [];
page.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => logs.push(`[pageerror] ${e}`));

// учёт воспроизведения: play() и исход
await page.addInitScript((force) => {
  const log = (window.__audio = []);
  window.__blocked = force;
  for (const t of ["pointerdown", "keydown"]) window.addEventListener(t, () => (window.__blocked = false), true);
  const origPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (window.__blocked) {
      // имитация политики автовоспроизведения: до первого жеста play() отклоняется
      log.push({ src: "", t: Math.round(performance.now()), result: "blocked:NotAllowedError" });
      return Promise.reject(new DOMException("play() blocked", "NotAllowedError"));
    }
    const rec = { src: (this.currentSrc || this.src || "").slice(0, 40), t: Math.round(performance.now()), result: "pending" };
    log.push(rec);
    return origPlay.call(this).then(
      () => { rec.result = "ok"; },
      (e) => { rec.result = `reject:${e.name}`; throw e; },
    ).then(() => {
      this.addEventListener("ended", () => { rec.ended = Math.round(performance.now()); rec.dur = +this.duration.toFixed(2); });
      this.addEventListener("error", () => { rec.mediaError = this.error?.code; });
      return undefined;
    });
  };
  // счётчик, сколько раз speechSynthesis реально стартовал
  if ("speechSynthesis" in window) {
    const ss = window.speechSynthesis;
    const origSpeak = ss.speak.bind(ss);
    window.__ssStarts = 0;
    ss.speak = (u) => { u.addEventListener("start", () => window.__ssStarts++); origSpeak(u); };
  }
}, !!process.env.FORCE_REJECT);

const tts = [];
await page.route("**/api/tts", async (route) => {
  const body = JSON.parse(route.request().postData() || "{}");
  tts.push(body.text);
  await route.fulfill({ status: 200, contentType: "audio/wav", headers: { "cache-control": "no-store" }, body: WAV });
});
await page.route("**/api/chat", async (route) => {
  await route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ reply: "Тест звука. Раз, два, три. Слышно меня?" }),
  });
});
await page.route(/\/api\/(?!tts|chat)/, (route) => route.fulfill({ status: 404, body: "" }));

await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.waitForSelector("canvas", { timeout: 30000 });
await page.waitForTimeout(1500);
// NOGESTURE=1: реплика без единого жеста (как ответ на голос, без клика).
// FORCE_REJECT=1: play() отклоняется (NotAllowedError) до первого жеста —
// проверяем, что фраза ждёт нажатия, а не глохнет молча.
if (!process.env.NOGESTURE) {
  await page.mouse.click(450, 300);
  await page.fill('input[aria-label="Сообщение"]', "привет");
  await page.keyboard.press("Enter");
} else {
  await page.evaluate(() => {
    const input = document.querySelector('input[aria-label="Сообщение"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, "привет");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.form.requestSubmit();
  });
}
await page.waitForTimeout(WAIT_MS);
if (process.env.FORCE_REJECT) {
  const pre = await page.evaluate(() => document.querySelector('[role="alert"]')?.textContent ?? "");
  console.log(`уведомление до жеста: ${pre || "(нет)"}`);
  const before = await page.evaluate(() => window.__audio.filter((a) => a.result === "ok").length);
  console.log(`до жеста: проиграно фраз ${before}`);
  await page.mouse.click(450, 300);
  await page.waitForTimeout(WAIT_MS);
}

const audio = await page.evaluate(() => window.__audio);
const ss = await page.evaluate(() => window.__ssStarts ?? "n/a");
console.log(`браузер: ${browser.version()} ${CHANNEL ?? "chromium"}`);
console.log(`/api/tts запросов: ${tts.length} ${JSON.stringify(tts)}`);
console.log(`play() вызовов: ${audio.length}`);
for (const a of audio) console.log("  ", JSON.stringify(a));
const notice = await page.evaluate(() => document.querySelector('[role="alert"]')?.textContent ?? "");
console.log(`уведомление: ${notice || "(нет)"}`);
console.log(`speechSynthesis старты: ${ss}`);
console.log("--- console ---");
console.log(logs.slice(-25).join("\n") || "(пусто)");
await browser.close();
