#!/usr/bin/env node
/**
 * Смоук-тест клиента: приложение открывается, оба персонажа рендерятся,
 * голова действительно поворачивается.
 *
 * Отличается от unit-теста headTurn тем, что идёт полным контуром:
 * vite dev → React → canvas → requestAnimationFrame. Ловит то, чего
 * математика не поймает: мёртвый WebGL, упавший импорт ассетов, разрыв
 * между персонажем и активным ригом.
 *
 *   npm run smoke
 *
 * Два подводных камня, на которых первая версия ловила ложные падения:
 *  1) читать канвас через drawImage нельзя — FaceRig берёт контекст без
 *     preserveDrawingBuffer, и после композитинга буфер пуст (mean=0).
 *     Поэтому сравниваем настоящие скриншоты (page.screenshot).
 *  2) window.faceRig/robotRig живут до перезаписи конструктором: после смены
 *     персонажа хэндл может указывать на утилизированный риг с остановленным
 *     rAF, и поза «не двигается». Перед каждым переключением зануляем оба.
 *  3) в page.evaluate/waitForFunction нельзя передавать код строкой: Playwright
 *     вычисляет строку как выражение, "() => ..." становится объектом-функцией,
 *     он truthy всегда — ожидание resolve'ится мгновенно, а стрелка не вызывается.
 *  4) rig.setMood напрямую не работает: useEffect в useAgent тут же ставит своё
 *     shown, а через 4.5 с сбрасывает mood на calm. Фазу задаём стором —
 *     window.faceAgent.setPhase, как это делает само приложение.
 */

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const PORT = Number(process.env.SMOKE_PORT || 5319);
const ROOT = new URL("..", import.meta.url).pathname;
const OUT = mkdtempSync(join(tmpdir(), "mila-smoke-"));
const BASE_KB = 25; // пустой канвас сжимается в килобайты, живой портрет — в сотни
const results = [];
let server = null;

function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "ok  " : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

async function waitForServer(timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`http://127.0.0.1:${PORT}/`)).ok) return true;
    } catch {
      /* ещё не поднялся */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

/** Снимок канваса в файл; возвращает размер и содержимое для побайтового сравнения. */
async function shot(page, tag) {
  const file = join(OUT, `${tag}.png`);
  await page.locator("canvas").screenshot({ path: file });
  const buf = readFileSync(file);
  return { bytes: buf, kb: +(buf.length / 1024).toFixed(1) };
}

function changed(a, b) {
  if (a.bytes.length !== b.bytes.length) return true;
  return !a.bytes.equals(b.bytes);
}

/** Ждёт, пока конструктор активного персонажа опубликует свой хэндл. */
async function waitForRig(page, handle) {
  return page
    .waitForFunction((h) => !!window[h], handle, { timeout: 25000 })
    .then(() => true)
    .catch(() => false);
}

/** Переключает персонажа и ждёт его риг. */
async function selectCharacter(page, label, handle) {
  // Старые хэндлы живут до перезаписи конструктором: после смены персонажа
  // window.faceRig может указывать на утилизированный риг с остановленным rAF.
  await page.evaluate(() => {
    window.faceRig = null;
    window.robotRig = null;
  });
  await page.evaluate((text) => {
    const btn = [...document.querySelectorAll(".character-option")].find((b) =>
      b.textContent?.trim().toLowerCase().startsWith(text),
    );
    if (!btn) throw new Error(`кнопка персонажа «${text}» не найдена`);
    btn.click();
  }, label);
  const ok = await waitForRig(page, handle);
  await page.waitForTimeout(1600);
  return ok;
}

const readYaw = (h) => {
  const rig = window[h];
  return rig && rig.pose ? rig.pose.yaw : null;
};

/** фаза приложения -> поза, которую должен показать риг */
const PHASES = [
  ["calm", "idle", null],
  ["think", "thinking", 6],
  ["listen", "listening", 3],
];

async function rigTurns(page, handle, name) {
  for (const [mood, phase, minDeg] of PHASES) {
    // фазу ставим стором приложения: rig.setMood напрямую useAgent тут же
    // перезаписывает своим shown
    let before;
    try {
      before = await page.evaluate(([p, h, m]) => {
        const agent = window.faceAgent;
        if (!agent) throw new Error("window.faceAgent не опубликован");
        // held даёт позу для idle; для thinking/listening фаза важнее held.
        agent.setHeld(m);
        agent.setPhase(p);
        // покачивание в покое только размывает измерение амплитуды позы
        if (h === "faceRig" && window.faceRig) window.faceRig.calmMotion = true;
        if (h === "robotRig" && window.robotRig) window.robotRig.reduceMotion = false;
        return agent.shown();
      }, [phase, handle, mood]);
    } catch (e) {
      record(`${name}: фаза переключается стором приложения`, false, String(e).slice(0, 120));
      return;
    }
    await page.waitForTimeout(2400);
    const shown = await page.evaluate(() => window.faceAgent?.shown() ?? null);
    const yaw = await page.evaluate(readYaw, handle);
    if (yaw === null) {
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
      record(`${name}: ${mood} — голова поворачивается (≥${minDeg}°)`, Math.abs(deg) >= minDeg, `${deg.toFixed(1)}°`);
    }
  }
}

async function main() {
  server = spawn("npx", ["vite", "--port", String(PORT), "--strictPort"], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const log = [];
  server.stdout.on("data", (d) => log.push(String(d)));
  server.stderr.on("data", (d) => log.push(String(d)));

  if (!(await waitForServer())) {
    record("dev-сервер поднялся", false, log.join("").slice(-400));
    return;
  }
  record("dev-сервер поднялся", true, `:${PORT}`);

  const browser = await chromium.launch({
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "load" });
  await page.waitForSelector("canvas", { timeout: 20000 });
  await page.waitForSelector(".character-option", { timeout: 20000 });
  record("страница собрана: канвас и переключатель персонажей", true);

  // --- Мила (по умолчанию) ---
  const milaReady = await page
    .waitForFunction("() => !!window.robotRig", { timeout: 25000 })
    .then(() => true)
    .catch(() => false);
  record("Мила: риг инициализирован", milaReady);
  if (milaReady) {
    const a = await shot(page, "mila-calm");
    record("Мила: кадр не пустой", a.kb > BASE_KB, `${a.kb} КБ`);
    await rigTurns(page, "robotRig", "Мила");
    const b = await shot(page, "mila-think");
    record("Мила: картинка меняется между позами", changed(a, b));
  }

  // --- Вера ---
  const veraReady = await selectCharacter(page, "вера", "faceRig");
  record("Вера: риг инициализирован после переключения", veraReady);
  if (veraReady) {
    const a = await shot(page, "vera-calm");
    record("Вера: кадр не пустой (WebGL рендерится)", a.kb > BASE_KB, `${a.kb} КБ`);
    await rigTurns(page, "faceRig", "Вера");
    const b = await shot(page, "vera-think");
    record("Вера: картинка меняется между позами", changed(a, b));
  }

  // --- обратный ход: переключение туда-обратно не ломает приложение ---
  const back = await selectCharacter(page, "мила", "robotRig");
  record("переключение обратно на Милу работает", back);

  record("нет ошибок страницы", errors.length === 0, errors.slice(0, 2).join(" | ").slice(0, 240));

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\nскриншоты: ${OUT}`);
  console.log(`итог: ${results.length - failed.length}/${results.length} пройдено`);
  if (failed.length) process.exitCode = 1;
}

main()
  .catch((e) => {
    record("смоук завершился без исключения", false, String(e).slice(0, 300));
    process.exitCode = 1;
  })
  .finally(() => {
    if (!process.env.SMOKE_KEEP && server) server.kill("SIGTERM");
  });
