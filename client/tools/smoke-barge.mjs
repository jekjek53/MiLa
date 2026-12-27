#!/usr/bin/env node
/**
 * Смоук перебивания: пользователь может обрать агента голосом, пока тот говорит.
 *
 *   npm run smoke:barge
 *
 * Настоящий микрофон в headless Chromium недоступен, поэтому до кода
 * приложения подставляется фальшивый SpeechRecognition с окном `window.__mic`:
 * `listening` — слушает ли сейчас код приложения, `say(text, final)` — строка
 * распознавания. Дальше проверяется собственный код приложения: слушание не
 * глушат во время озвучки, строка проходит через фильтр эха, решение
 * перебивания закрывает ход и открывает новый.
 *
 * Почему проверяем именно так:
 *  1) «микрофон не глушат» видим по `__mic.listening`, а не по кнопке: кнопка
 *     показывает желание пользователя (micOn), а пауза внутри слушателя.
 *  2) `say()` возвращает false, если сессия не запущена, — поэтому проверка
 *     «перебил» не может пройти на мёртвом микрофоне.
 *  3) фазы ждём через `window.faceAgent.phase()`, а не по таймерам: речь идёт
 *     с разной скоростью, и ждём мы именно перехода.
 */

import { openPage, record, startServer, summary, waitForAgent, waitForRig } from "./smoke-lib.mjs";

const MIC_FAKE = `
window.__mic = { instances: [], listening: false, say(t, isFinal) { let hit = false; for (const i of this.instances) hit = i.say(t, isFinal) || hit; return hit; } };
class FakeRecognition {
  constructor() { this.onresult = null; this.onerror = null; this.onend = null; this.results = []; this.running = false; window.__mic.instances.push(this); }
  start() { if (this.running) return; this.running = true; window.__mic.listening = true; }
  stop() { this.running = false; window.__mic.listening = false; if (this.onend) this.onend(); }
  abort() { this.running = false; window.__mic.listening = false; this.results = []; }
  say(text, isFinal) {
    if (!this.running) return false;
    this.results.push({ transcript: text, final: !!isFinal });
    if (!this.onresult) return false;
    this.onresult({ results: this.results.map((r) => ({ isFinal: r.final, 0: { transcript: r.transcript } })) });
    return true;
  }
}
window.SpeechRecognition = FakeRecognition;
localStorage.setItem("mila-voice-v1", JSON.stringify({ ttsProvider: "browser", verbosity: "detailed", bargeIn: true }));
`;

const ask = async (page) => {
  await page.fill('input[aria-label="Сообщение"]', "расскажи про когнитивные архитектуры");
  await page.press('input[aria-label="Сообщение"]', "Enter");
};

const phase = (page) => page.evaluate(() => window.faceAgent.phase());
const listening = (page) => page.evaluate(() => window.__mic.listening);
const interrupts = (page) => page.evaluate(() => window.faceAgent.interrupts());
const say = (page, text, isFinal = false) => page.evaluate(([t, f]) => window.__mic.say(t, f), [text, isFinal]);

const waitPhase = (page, wanted, ms = 25000) =>
  page
    .waitForFunction((p) => window.faceAgent.phase() === p, wanted, { timeout: ms })
    .then(() => true)
    .catch(() => false);

async function main() {
  const server = await startServer();
  const { browser, page, errors } = await openPage(server.url, MIC_FAKE);

  const ready = (await waitForRig(page, "faceRig")) && (await waitForAgent(page));
  record("Мила: риг и стор доступны", ready);
  if (!ready) {
    await browser.close();
    server.kill();
    return summary();
  }

  record("фальшивый микрофон подставлен", await listening(page), `сессий: ${await page.evaluate(() => window.__mic.instances.length)}`);

  // --- перебивание включено: микрофон живёт вместе с речью ---
  await ask(page);
  const spoke = await waitPhase(page, "speaking");
  record("агент начал отвечать", spoke, `фаза ${await phase(page)}`);
  // Скорость озвучки непостоянна (зависит от нагрузки на машину), поэтому
  // ждём накопления текста, а не фиксированные секунды: порог проверки — 10
  // знаков, на медленном старте 2,6 с давали 7–10 и проверка падала ложно.
  let spoken = "";
  const spokenDeadline = Date.now() + 8000;
  while (spoken.length <= 10 && Date.now() < spokenDeadline) {
    await page.waitForTimeout(300);
    spoken = await page.evaluate(() => window.faceAgent.spoken());
  }
  record("микрофон слушает во время речи", await listening(page));
  record("агент считает произнесённое (нужно для эха)", spoken.length > 10, `${spoken.length} зн.: "${spoken}"`);

  // --- эхо из колонок речь не обрывает ---
  const echo = await page.evaluate(() => window.faceAgent.spoken().split(/\s+/).filter(Boolean).slice(-4).join(" "));
  const echoed = await say(page, echo);
  await page.waitForTimeout(400);
  record("эхо собственной фразы проигнорировано", echoed && (await interrupts(page)) === 0 && (await phase(page)) === "speaking", `"${echo}"`);

  // --- две слова своей темы = перебивание ---
  const said = await say(page, "постой, у меня другой вопрос");
  await page.waitForTimeout(150);
  const interrupted = await interrupts(page);
  const moved = (await phase(page)) !== "speaking";
  record("реплика во время речи прерывает озвучку", said && moved && interrupted === 1, `прерываний: ${interrupted}`);
  const shown = await page.evaluate(() => document.body.innerText.includes("другой вопрос"));
  record("перебивание ушло в чат как ход пользователя", shown);

  // --- короткая команда работает и одним словом ---
  await ask(page);
  const spoke2 = await waitPhase(page, "speaking");
  await page.waitForTimeout(900);
  if (spoke2) {
    const stop = await say(page, "стоп");
    await page.waitForTimeout(200);
    record("слово «стоп» обрывает речь", stop && (await interrupts(page)) === 2, `фаза ${await phase(page)}`);
  } else {
    record("слово «стоп» обрывает речь", false, "агент не успел заговорить");
  }

  // --- выключенное перебивание возвращает прежнее поведение ---
  await waitPhase(page, "idle", 20000);
  await page.click('button[aria-label="Настройки голоса"]');
  const opened = await page
    .waitForSelector(".settings-panel", { timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  // React обновит aria-pressed только на следующем рендере, поэтому ждём, а не читаем сразу.
  const toggled =
    opened &&
    (await page.evaluate(() => {
      const btn = [...document.querySelectorAll(".settings-option")].find((b) => b.textContent?.includes("Слушать, пока говорю"));
      if (!btn) return false;
      btn.click();
      return true;
    })) &&
    (await page
      .waitForFunction(() => {
        const btn = [...document.querySelectorAll(".settings-option")].find((b) => b.textContent?.includes("Молчать, пока говорю"));
        return !!btn && btn.getAttribute("aria-pressed") === "false";
      }, null, { timeout: 4000 })
      .then(() => true)
      .catch(() => false));
  record("перебивание выключается в настройках", toggled);
  await page.click(".settings-close");

  await ask(page);
  const spoke3 = await waitPhase(page, "speaking");
  await page.waitForTimeout(700);
  const muted = !(await listening(page));
  const dead = !(await say(page, "и тут я снова перебиваю"));
  const still = (await phase(page)) === "speaking" && (await interrupts(page)) === 2;
  record("с выключенным перебиванием микрофон глушится", spoke3 && muted && dead && still);

  const mine = errors.filter((e) => !/Failed to load resource|ERR_CONNECTION_REFUSED/.test(e));
  record(
    "нет ошибок приложения (кроме недоступного бота на 7860)",
    mine.length === 0,
    mine.slice(0, 2).join(" | ").slice(0, 240),
  );

  await browser.close();
  server.kill();
  return summary();
}

main()
  .then((n) => {
    if (n) process.exitCode = 1;
  })
  .catch((e) => {
    record("смоук завершился без исключения", false, String(e).slice(0, 300));
    process.exitCode = 1;
  });
