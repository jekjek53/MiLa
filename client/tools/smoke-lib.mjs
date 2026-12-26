#!/usr/bin/env node
/**
 * Общая часть смоук-тестов клиента: dev-сервер, браузер, снимки канваса,
 * переключение персонажей и замер позы головы.
 *
 * Отличается от unit-теста headTurn тем, что идёт полным контуром:
 * vite dev → React → canvas → requestAnimationFrame. Ловит то, чего
 * математика не поймает: мёртвый WebGL, упавший импорт ассетов, разрыв
 * между персонажем и активным ригом.
 *
 * Сценарии разнесены по двум файлам, потому что переключение персонажа —
 * самая дорогая часть (заново грузятся все ассеты и поднимается новый риг),
 * а проверяет она только проводку состояния:
 *
 *   npm run smoke          — приложение открылось, риг живой, голова поворачивается
 *   npm run smoke:switch   — туда-обратное переключение Мила <-> Вера
 *
 * Подводные камни, на которых первая версия давала ложные результаты:
 *  1) читать канвас через drawImage нельзя — FaceRig берёт контекст без
 *     preserveDrawingBuffer, и после композитинга буфер пуст (mean=0).
 *     Поэтому сравниваем настоящие скриншоты канваса побайтно.
 *  2) window.faceRig/robotRig живут до перезаписи конструктором: после смены
 *     персонажа хэндл может указывать на утилизированный риг с остановленным
 *     rAF, и поза «не двигается». Перед каждым переключением зануляем оба.
 *  3) в page.evaluate/waitForFunction нельзя передавать код строкой: Playwright
 *     вычисляет строку как выражение, "() => ..." становится объектом-функцией,
 *     он truthy всегда — ожидание resolve'ится мгновенно, а стрелка не вызывается.
 *     (Из-за этого проверки «риг инициализирован» молча проходили всегда.)
 *  4) rig.setMood напрямую не работает: useEffect в useAgent тут же ставит своё
 *     shown, а через 4.5 с сбрасывает mood на calm. Фазу задаём стором —
 *     window.faceAgent.setPhase, как это делает само приложение.
 */

import { spawn } from "node:child_process";
import { groupStats } from "./pngstats.mjs";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

export const PORT = Number(process.env.SMOKE_PORT || 5319);
export const EXTERNAL = process.env.SMOKE_URL || "";
export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const OUT = mkdtempSync(join(tmpdir(), "mila-smoke-"));
export const BASE_KB = 25; // пустой канвас сжимается в килобайты, живой портрет — в сотни
export const SETTLE = 1800; // позе нужно дойти до цели: ease 2.8 => 99% за 1.6 c
/**
 * Сколько времени *симуляции* должно пройти, чтобы поза сошлась. Настенный
 * часы не годятся: на swiftshader rAF идёт ~7 кадров/с, и из 1.8 c реального
 * времени в модели проходит ~0.7 c — поза замерается на полпути (из-за этого
 * «listen» давал -2.7° вместо -5.7°).
 */
export const SIM_SETTLE = 2.2;

const results = [];
let t0 = Date.now();
let last = t0;

/** Проверка + попутно тайминг: без него смоук непостижимо долгий, и непонятно почему. */
export function record(name, ok, detail = "") {
  const now = Date.now();
  results.push({ name, ok, detail, ms: now - last });
  last = now;
  console.log(`${ok ? "ok  " : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}  [${now - t0} мс]`);
}

export function summary() {
  const failed = results.filter((r) => !r.ok);
  const slowest = [...results].sort((a, b) => b.ms - a.ms).slice(0, 3);
  console.log(`\nскриншоты: ${OUT}`);
  console.log(
    "дольше всего: " +
      slowest.map((r) => `${r.name} ${r.ms} мс`).join(" | "),
  );
  console.log(`итог: ${results.length - failed.length}/${results.length} пройдено за ${(Date.now() - t0) / 1000} c`);
  return failed.length;
}

/** Поднимает vite dev или подключается к уже запущенному (SMOKE_URL). */
export async function startServer() {
  if (EXTERNAL) {
    const ok = await probe(EXTERNAL);
    record("внешний dev-сервер отвечает", ok, EXTERNAL);
    return { url: EXTERNAL, kill: () => {} };
  }
  // shell нужен на Windows: без него spawn ищет бинарник «npx» без .cmd/.bat
  const server = spawn("npx", ["vite", "--port", String(PORT), "--strictPort"], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32",
  });
  const log = [];
  server.stdout.on("data", (d) => log.push(String(d)));
  server.stderr.on("data", (d) => log.push(String(d)));
  const url = `http://127.0.0.1:${PORT}`;
  const ok = await probe(url, 60000);
  record("dev-сервер поднялся", ok, ok ? url : log.join("").slice(-400));
  return { url, kill: () => server.kill("SIGTERM") };
}

async function probe(url, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(url)).ok) return true;
    } catch {
      /* ещё не поднялся */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

/**
 * Страница с приложением. `init` — скрипт, который успевает подействовать до
 * кода приложения (подставить фальшивый микрофон, задать настройки).
 */
export async function openPage(url, init = "") {
  const args = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--mute-audio"];
  let browser;
  try {
    browser = await chromium.launch({ args });
  } catch (e) {
    // браузер Playwright не скачан (cdn.playwright.dev недоступен) —
    // берём установленный системный Chrome
    if (!String(e).includes("Executable doesn't exist")) throw e;
    browser = await chromium.launch({ channel: "chrome", args });
  }
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  if (init) await page.addInitScript(init);
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("canvas", { timeout: 20000 });
  await page.waitForSelector(".character-option", { timeout: 20000 });
  return { browser, page, errors };
}

/** Снимок канваса в файл; возвращает размер и содержимое для побайтового сравнения. */
export async function shot(page, tag) {
  const file = join(OUT, `${tag}.png`);
  await page.locator("canvas").screenshot({ path: file });
  const buf = readFileSync(file);
  return { bytes: buf, kb: +(buf.length / 1024).toFixed(1) };
}

/**
 * Яркость полости рта: бокс берётся из центра кропа LUT (он покрывает губы),
 * а не из группы рта — группа в обоих ригах вырождена. Нужен именно внутренний
 * бокс: на всём кропе средняя яркость не падает даже когда между губами чёрная
 * дыра (проверено: кроп 112, полость 45).
 */
/**
 * { cavity: яркость полости, teeth: яркость верхней полосы полости } — оба замера
 * внутри одного кадра; `teeth.p95` — признак того, что в рту есть светлый зубной
 * ряд, а не только чёрный зев.
 */
export async function mouthCavity(page, handle = "faceRig") {
  const geo = await page.evaluate((h) => {
    const rig = window[h].bundle.rig, b = rig.lut ? rig.lut.box : rig.crop.mouth;
    const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
    const hw = (b[2] - b[0]) * 0.25, hh = (b[3] - b[1]) * 0.12;
    const x0 = cx - hw, x1 = cx + hw, y0 = cy - hh, y1 = cy + hh;
    return { size: rig.size, box: [x0, y0, x1, y1], top: [x0, y0, x1, y0 + (y1 - y0) * 0.45] };
  }, handle);
  const url = await page.evaluate(
    () =>
      new Promise((done) => {
        requestAnimationFrame(() => {
          try {
            done(document.querySelector("canvas").toDataURL("image/png"));
          } catch (e) {
            done("ERR:" + e.message);
          }
        });
      }),
  );
  if (String(url).startsWith("ERR:")) return null;
  const file = join(OUT, `cavity-${handle}.png`);
  writeFileSync(file, Buffer.from(String(url).slice(String(url).indexOf(",") + 1), "base64"));
  const S = geo.size;
  const nrm = (b) => [b[0] / S[0], b[1] / S[1], (b[2] - b[0]) / S[0], (b[3] - b[1]) / S[1]];
  return { cavity: groupStats(file, nrm(geo.box)), teeth: groupStats(file, nrm(geo.top)) };
}

export function changed(a, b) {
  if (a.bytes.length !== b.bytes.length) return true;
  return !a.bytes.equals(b.bytes);
}

/** Ждёт, пока конструктор активного персонажа опубликует свой хэндл. */
export function waitForRig(page, handle) {
  return page
    .waitForFunction((h) => !!window[h], handle, { timeout: 25000 })
    .then(() => true)
    .catch(() => false);
}

export async function waitForAgent(page) {
  return page
    .waitForFunction(() => !!window.faceAgent, null, { timeout: 20000 })
    .then(() => true)
    .catch(() => false);
}

/** Переключает персонажа кнопкой в шапке и ждёт его риг. */
export async function selectCharacter(page, label, handle) {
  await page.evaluate(() => {
    window.faceRig = null;
    window.robotRig = null;
  });
  const clicked = await page.evaluate((text) => {
    const btn = [...document.querySelectorAll(".character-option")].find((b) =>
      b.textContent?.trim().toLowerCase().startsWith(text),
    );
    if (!btn) return false;
    btn.click();
    return true;
  }, label);
  if (!clicked) return false;
  const ok = await waitForRig(page, handle);
  await page.waitForTimeout(400);
  return ok;
}

const setPhase = ([p, h, m]) => {
  const agent = window.faceAgent;
  if (!agent) throw new Error("window.faceAgent не опубликован — смоук требует dev-сбор");
  // held даёт позу для idle; для thinking/listening фаза важнее held
  agent.setHeld(m);
  agent.setPhase(p);
  // покачивание в покое только размывает измерение амплитуды позы
  if (h === "faceRig" && window.faceRig) window.faceRig.calmMotion = true;
  if (h === "robotRig" && window.robotRig) window.robotRig.reduceMotion = false;
  return agent.shown();
};

/** Ждём, пока риг докрутится: по внутреннему времени, а не по часам. */
export async function settle(page, handle, seconds = SIM_SETTLE) {
  const t0 = await page.evaluate((h) => Number(window[h]?.time ?? 0), handle);
  if (!t0) {
    await page.waitForTimeout(SETTLE); // риг не ведёт времени — остаёмся на старых 1.8 c
    return;
  }
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const now = Number(await page.evaluate((h) => window[h]?.time ?? 0, handle));
    if (now - t0 >= seconds) break;
    await page.waitForTimeout(120);
  }
}

/**
 * Прогоняет фазы через стор приложения и меряет угол головы.
 * thinking -> «think», listening -> «listen»; для idle поза берётся из held.
 */
export async function rigTurns(page, handle, name, phases) {
  if (!(await waitForAgent(page))) {
    record(`${name}: стор разговора доступен (window.faceAgent)`, false, "хэндл не опубликован");
    return;
  }
  for (const [mood, phase, minDeg] of phases) {
    let before;
    try {
      before = await page.evaluate(setPhase, [phase, handle, mood]);
    } catch (e) {
      record(`${name}: фаза переключается стором приложения`, false, String(e).slice(0, 120));
      return;
    }
    await settle(page, handle);
    const [shown, yaw] = await page.evaluate(([h]) => {
      const rig = window[h];
      return [
        window.faceAgent ? window.faceAgent.shown() : null,
        rig && rig.pose ? rig.pose.yaw : null,
      ];
    }, [handle]);
    if (yaw === null || yaw === undefined) {
      record(`${name}: поза читается из ${handle}`, false, "rig.pose недоступен");
      return;
    }
    record(
      `${name}: фаза «${phase}» дошла до рига`,
      shown === mood,
      `shown=${shown ?? "null"} (до перерисовки: ${before})`,
    );
    const deg = (yaw * 180) / Math.PI;
    if (minDeg === null) {
      record(`${name}: ${mood} — смотрит прямо`, Math.abs(deg) < 9, `${deg.toFixed(1)}°`);
    } else {
      record(
        `${name}: ${mood} — голова поворачивается (≥${minDeg}°)`,
        Math.abs(deg) >= minDeg,
        `${deg.toFixed(1)}°`,
      );
    }
  }
}

export const PHASES_FULL = [
  ["calm", "idle", null],
  ["think", "thinking", 6],
  ["listen", "listening", 3],
];
