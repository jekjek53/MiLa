#!/usr/bin/env node
// Пробник залипаний: что держит главный поток во время живой речи.
// Фиксирует: интервалы rAF (>33 мс = пропущенный кадр), длинные задачи
// (PerformanceObserver longtask), время update/draw рига и ожидание загрузки
// кадра в ensure (switchTo ждёт картинку). Заглушка бэкенда — как в
// probe_jumps (WAV-тон вместо TTS), без генераций.
//   node tools/probe_stall.mjs          (CHANNEL=msedge — для Edge, иначе chromium)
import { chromium } from "playwright";
import { mockBackend } from "./backend_mock.mjs";

const CHANNEL = process.env.CHANNEL || undefined;
const APP = process.env.APP_URL || "http://localhost:5173/";
const TEXT = process.env.TEXT || "расскажи длинную шутку про космос и гравитацию и про то, как светит солнце";

const browser = await chromium.launch({ channel: CHANNEL });
const page = await browser.newPage({ viewport: { width: 900, height: 1000 } });
const logs = [];
page.on("pageerror", (e) => logs.push(`[pageerror] ${e}`));
if (!process.env.LIVE_BACKEND) await mockBackend(page);

await page.goto(APP, { waitUntil: "domcontentloaded" });
await page.waitForSelector("canvas", { timeout: 30000 });
await page.waitForTimeout(2500);

// инструментирование до начала речи: таймеры на экземпляре рига
await page.evaluate(() => {
  const r = window.faceRig;
  if (!r) throw new Error("нет faceRig");
  const st = (window.__st = { update: [], draw: [], load: [], miss: 0, longtasks: [], rafGaps: [], lastRaf: 0 });
  for (const name of ["update", "draw"]) {
    const orig = r[name].bind(r);
    r[name] = (...a) => {
      const t = performance.now();
      const v = orig(...a);
      st[name].push(performance.now() - t);
      return v;
    };
  }
  const origEnsure = r.ensure.bind(r);
  r.ensure = async (i) => {
    const t = performance.now();
    const ok = await origEnsure(i);
    st.load.push({ ms: performance.now() - t, ok });
    return ok;
  };
  // время смены кадра целиком (это и есть «рот застрял на кадре»)
  const origSwitch = r.switchTo.bind(r);
  st.switch = [];
  st.slow = [];
  r.switchTo = async (i, ...rest) => {
    const t = performance.now();
    // что известно о цели до ожидания: в дальнем наборе ли, далеко ли, в кэше ли
    const before = { ahead: (r.ahead ?? []).includes(i), dist: i - r.cur, cached: r.cache.has(r.bank.frames[i].f) };
    await origSwitch(i, ...rest);
    const dt = performance.now() - t;
    st.switch.push(dt);
    if (dt > 50) st.slow.push({ ms: Math.round(dt), ...before });
  };
  // сколько циклов догрузки идут одновременно и сколько картинок в полёте
  // считаем реальные одновременные проходы догрузки (warm), а не вызовы prefetch():
  // вызовы, которые сразу выходят по флагу, раньше искажали число «циклов»
  st.pfMax = 0; st.pfNow = 0; st.inflightMax = 0;
  const origWarm = r.warm.bind(r);
  r.warm = async (c) => {
    st.pfNow++;
    st.pfMax = Math.max(st.pfMax, st.pfNow);
    try { return await origWarm(c); } finally { st.pfNow--; }
  };
  const sampleInflight = () => {
    st.inflightMax = Math.max(st.inflightMax, r.loading.size);
    requestAnimationFrame(sampleInflight);
  };
  requestAnimationFrame(sampleInflight);
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) st.longtasks.push({ t: Math.round(e.startTime), ms: Math.round(e.duration) });
  }).observe({ type: "longtask", buffered: false });
  const raf = (now) => {
    if (st.lastRaf) st.rafGaps.push(now - st.lastRaf);
    st.lastRaf = now;
    requestAnimationFrame(raf);
  };
  requestAnimationFrame(raf);
});

await page.fill('input[aria-label="Сообщение"]', TEXT);
await page.press('input[aria-label="Сообщение"]', "Enter");
const t0 = Date.now();
let phases = [];
while (Date.now() - t0 < 25000) {
  const ph = await page.evaluate(() => window.faceAgent?.phase?.() ?? "?");
  phases.push(ph);
  if (ph === "idle" && phases.length > 40 && Date.now() - t0 > 4000) break;
  await page.waitForTimeout(100);
}

const s = await page.evaluate(() => {
  const st = window.__st;
  const q = (a, p) => {
    const b = [...a].sort((x, y) => x - y);
    return b.length ? +b[Math.min(b.length - 1, Math.floor(p * b.length))].toFixed(2) : 0;
  };
  const gaps = st.rafGaps;
  return {
    rafFrames: gaps.length,
    rafGapP50: q(gaps, 0.5),
    rafGapP95: q(gaps, 0.95),
    rafGapMax: q(gaps, 1),
    droppedFrames: gaps.filter((g) => g > 33).length,
    updateMs: { p50: q(st.update, 0.5), p95: q(st.update, 0.95), max: q(st.update, 1) },
    drawMs: { p50: q(st.draw, 0.5), p95: q(st.draw, 0.95), max: q(st.draw, 1) },
    loadMs: { n: st.load.length, p50: q(st.load.map((x) => x.ms), 0.5), p95: q(st.load.map((x) => x.ms), 0.95), max: q(st.load.map((x) => x.ms), 1), misses: st.load.filter((x) => !x.ok).length },
    longtasks: st.longtasks.length,
    longtaskMaxMs: st.longtasks.reduce((m, x) => Math.max(m, x.ms), 0),
    longtaskTotalMs: st.longtasks.reduce((m, x) => m + x.ms, 0),
    switchMs: { n: st.switch.length, p50: q(st.switch, 0.5), p95: q(st.switch, 0.95), max: q(st.switch, 1) },
    networkLoads: st.load.filter((x) => x.ms > 1).length,
    prefetchLoopsMax: st.pfMax,
    switchOver100: st.switch.filter((x) => x > 100).length,
    slow: st.slow,
    fallbacks: window.faceRig.stats.fallbacks,
    inflightMax: st.inflightMax,
    missCounter: window.faceRig.stats.miss,
    cache: window.faceRig.cache.size,
  };
});
const phaseSet = [...new Set(phases)].join(",");
console.log(`фазы: ${phaseSet}; замер ${((Date.now() - t0) / 1000).toFixed(1)} с`);
console.log(JSON.stringify(s, null, 2));
console.log("--- console ---");
console.log(logs.slice(-10).join("\n") || "(пусто)");
await browser.close();
