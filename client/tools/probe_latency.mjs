#!/usr/bin/env node
// Замер пути «реплика → первый звук» на живом бэкенде: сколько уходит в
// /api/chat, сколько в /api/tts и когда реально стартует play().
// Микрофон не нужен — фраза печатается в поле ввода, как в probe_audio.
//   node tools/probe_latency.mjs            CHANNEL=msedge — в Edge
//   PHRASE="..." TTS_PROVIDER=elevenlabs    чтобы мерить другой провайдер
import { chromium } from "playwright";

const URL = process.env.APP_URL || "http://127.0.0.1:5173/";
const CHANNEL = process.env.CHANNEL || undefined;
const PHRASE = process.env.PHRASE || "привет, как дела";
const WAIT_MS = Number(process.env.WAIT_MS || 90000);

const browser = await chromium.launch({ channel: CHANNEL, args: ["--no-sandbox"] });
const ctx = await browser.newContext({ viewport: { width: 900, height: 1000 } });
const page = await ctx.newPage();

await page.addInitScript((provider) => {
  if (provider) {
    try {
      localStorage.setItem("mila-voice-v1", JSON.stringify({ ttsProvider: provider, verbosity: "short", bargeIn: false }));
    } catch { /* private mode */ }
  }
  const net = (window.__net = []);
  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : input?.url || "";
    if (!/\/api\/(chat|tts)/.test(url)) return origFetch.call(this, input, init);
    const rec = { url: url.replace(/^.*\/api/, "/api"), t0: Math.round(performance.now()) };
    net.push(rec);
    return origFetch.call(this, input, init).then(
      (res) => { rec.t1 = Math.round(performance.now()); rec.status = res.status; return res; },
      (e) => { rec.t1 = Math.round(performance.now()); rec.err = String(e); throw e; },
    );
  };

  const plays = (window.__audio = []);
  const origPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    const rec = { t: Math.round(performance.now()), src: (this.currentSrc || this.src || "").slice(0, 60) };
    plays.push(rec);
    return origPlay.call(this).then(
      () => { rec.result = "ok"; },
      (e) => { rec.result = `reject:${e.name}`; throw e; },
    );
  };
}, process.env.TTS_PROVIDER || "");

const logs = [];
page.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => logs.push(`[pageerror] ${e}`));

await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.waitForSelector("canvas", { timeout: 30000 });
await page.waitForTimeout(1500);
await page.mouse.click(450, 300);
await page.fill('input[aria-label="Сообщение"]', PHRASE);
await page.evaluate(() => { window.__tEnter = performance.now(); });
await page.keyboard.press("Enter");

// ждём первый успешный play() (или таймаут)
let first = null;
const deadline = Date.now() + WAIT_MS;
while (Date.now() < deadline) {
  first = await page.evaluate(() => window.__audio.find((a) => a.result === "ok") || null);
  if (first) break;
  await page.waitForTimeout(250);
}
const net = await page.evaluate(() => window.__net);
const enter = await page.evaluate(() => window.__tEnter ?? 0);
const reply = await page.evaluate(() => {
  const el = [...document.querySelectorAll('[data-message-author-role],article,div')]
    .map((d) => d.innerText || "")
    .filter((t) => t.length > 20);
  return el.slice(-2)[0]?.slice(0, 160) || "";
});

const chat = net.find((n) => n.url.includes("/api/chat"));
const ttss = net.filter((n) => n.url.includes("/api/tts"));

console.log(`браузер: ${browser.version()} ${CHANNEL ?? "chromium"}`);
console.log(`провайдер TTS (настройки клиента) берётся из localStorage; фраза: "${PHRASE}"`);
if (chat) console.log(`/api/chat: ${chat.t1 - chat.t0} мс (отправлено t=${chat.t0}, ответ t=${chat.t1})`);
ttss.forEach((t, i) => console.log(`/api/tts[${i}]: ${t.t1 - t.t0} мс, статус ${t.status ?? "-"}`));
if (first) {
  const send = chat?.t0 ?? 0;
  console.log(`первый play(): t=${first.t} → ${first.t - send} мс от отправки реплики, результат ${first.result}`);
  console.log(`от Enter до первого звука: ${Math.round(first.t - enter)} мс`);
  if (chat) console.log(`chat→первый звук (ожидание TTS): ${first.t - chat.t1} мс`);
} else {
  console.log("первого play() не дождались — звука нет");
}
console.log(`play() всего: ${(await page.evaluate(() => window.__audio.length))}`);
if (reply) console.log(`ответ: ${reply.replace(/\n/g, " ")}`);
console.log("--- console ---");
console.log(logs.slice(-15).join("\n") || "(пусто)");
await browser.close();
