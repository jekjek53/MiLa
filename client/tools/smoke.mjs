#!/usr/bin/env node
/**
 * Смоук-тест клиента (быстрый контур): приложение открывается, риг Милы
 * (банк живых кадров) живой, кадр непустой, поза идёт вслед за фазой
 * разговора, а выбор кадра — вслед за желаемым состоянием.
 *
 *   npm run smoke
 *   SMOKE_URL=http://127.0.0.1:5199 npm run smoke   — по уже поднятому dev-серверу
 *
 * Переключение персонажей вынесено в smoke-switch.mjs: оно поднимает второй риг
 * и заново грузит ассеты, то есть в несколько раз дороже всего остального.
 * Общая часть и причины, по которым проверять надо именно так, — в smoke-lib.mjs.
 *
 * Мила больше не mesh: FaceRig остался для Веры, и его ассерты (сетка, LUT,
 * полость рта) теперь живут в smoke-switch. Здесь проверяется новое поведение:
 * банк загружен, кадр выбирается по состоянию, рот следует виземе, моргание
 * находит закрытые глаза. Каждая проверка мутируется: сломай pick()/desiredZ —
 * смоук обязан покраснеть.
 */

import {
  BASE_KB,
  PHASES_FULL,
  settle,
  changed,
  openPage,
  record,
  rigTurns,
  shot,
  startServer,
  summary,
  waitForRig,
} from "./smoke-lib.mjs";

/**
 * Заглушка SpeechRecognition до кода приложения (openPage → addInitScript).
 * Боевое распознавание в смоуке финализирует тишину пустыми фразами и
 * сбрасывает фазу listening в idle — кивки от этого умирают не из-за рига.
 * Стаб шлёт непрерывный interim (onInterim), пока включён флаг __talk:
 * приложение само ставит фазу и зовёт userActivity — ровно как на живой
 * речи. Коммита (onUtterance) нет → ни одного запроса к LLM.
 */
const STUB_RECOGNITION = `
window.SpeechRecognition = class {
  constructor() {
    this.onresult = null; this.onerror = null; this.onend = null;
    this.lang = ""; this.interimResults = false; this.continuous = false;
    this._i = 0;
  }
  start() {
    if (this._i) return;
    this._i = setInterval(() => {
      if (!window.__talk || !this.onresult) return;
      this.onresult({ results: [{ isFinal: false, 0: { transcript: "слышу тебя, продолжай" } }] });
    }, 400);
  }
  stop() {}
  abort() { clearInterval(this._i); this._i = 0; }
};
window.webkitSpeechRecognition = window.SpeechRecognition;
`;

/** RMS ошибки «выбранный кадр ↔ желаемая цель» и опорного кадра 0. */
const match = (page, i) =>
  page.evaluate((idx) => {
    const r = window.faceRig;
    const b = r.bank;
    const d = b.dims.length;
    const want = r.desired();
    const at = (k) => {
      let s = 0;
      for (let j = 0; j < d; j++) {
        const dz = b.zs[k * d + j] - want[j];
        s += dz * dz;
      }
      return Math.sqrt(s / d);
    };
    return { sel: at(idx < 0 ? r.cur : idx), ref: at(0), open: b.zs[r.cur * d], eye: b.zs[r.cur * d + 4] };
  }, i);

/** z открытости рта у выбранного кадра. */
const openZ = (page) =>
  page.evaluate(() => {
    const r = window.faceRig;
    return { sel: r.bank.zs[r.cur * r.bank.dims.length], want: r.desired()[0] };
  });

async function main() {
  const server = await startServer();
  if (!(await fetch(server.url).then((r) => r.ok, () => false))) {
    record("страница недоступна", false, server.url);
    server.kill();
    return summary();
  }

  const { browser, page, errors } = await openPage(server.url, STUB_RECOGNITION);
  record("страница собрана: канвас и переключатель персонажей", true);

  // Мила на банке кадров: bank.json из public/bank/mila, окно — faceRig
  const ready = await waitForRig(page, "faceRig");
  const identity = await page.evaluate(() => ({
    frames: window.faceRig?.bank?.frames?.length ?? 0,
    dims: window.faceRig?.bank?.dims?.length ?? 0,
  }));
  record(
    "Мила: банк кадров загружен",
    ready && identity.frames >= 900 && identity.dims === 9,
    `${identity.frames} кадров, осей ${identity.dims}`,
  );
  // «риг инициализирован» не значит «риг живой»: после HMR/StrictMode в
  // window.faceRig может висеть утилизированный инстанс с остановленным rAF.
  // Ждём прибавки времени с запасом по стене: на swiftshader rAF и рисование
  // кадров банка идут медленно, фиксированные 1.2 с давали ложный FAIL.
  const loopAlive = await page.evaluate(
    () =>
      new Promise((done) => {
        const t0 = window.faceRig.time;
        const end = Date.now() + 6000;
        const poll = () => {
          if (window.faceRig.time > t0 + 0.2) return done(true);
          if (Date.now() > end) return done(false);
          setTimeout(poll, 150);
        };
        poll();
      }),
  );
  record(
    "Мила: цикл анимации крутится (риг не утилизирован)",
    loopAlive,
    `time ${await page.evaluate(() => +window.faceRig.time.toFixed(1))}`,
  );

  if (ready) {
    const a = await shot(page, "mila-calm");
    record("Мила: кадр не пустой", a.kb > BASE_KB, `${a.kb} КБ`);
    await rigTurns(page, "faceRig", "Мила", PHASES_FULL);
    const b = await shot(page, "mila-think");
    record("Мила: картинка меняется между позами", changed(a, b), `${a.kb} -> ${b.kb} КБ`);

    // Выбор кадра обязан следовать за позой фазы: ошибка «кадр ↔ цель» у
    // выбранного кадра меньше, чем у стартового. Мутация: pick() → 0 всегда —
    // ошибки совпадут и проверка покраснеет.
    await page.evaluate(() => {
      window.faceAgent.setHeld(null);
      window.faceAgent.setPhase("thinking");
    });
    await settle(page, "faceRig", 1.6);
    const m = await match(page, -1);
    record(
      "Мила: выбранный кадр ближе к цели фазы, чем стартовый",
      m.sel <= m.ref - 0.05,
      `err ${m.sel.toFixed(3)} против опорного ${m.ref.toFixed(3)}`,
    );

    // Рот: визема управляет выбором. Полностью открытый рот должен дать кадр
    // с z.open ≥ 0.5 (верхняя треть референса), закрытый — опустить к медиане.
    await page.evaluate(() =>
      window.faceRig.setMouth({ open: 1, wide: 0.15, pucker: 0, press: 0, upperLip: 0 }),
    );
    await settle(page, "faceRig", 1.4);
    const mo = await openZ(page);
    record(
      "Мила: открытая визема выбирает кадр с открытым ртом (z ≥ 0.5)",
      mo.sel >= 0.5,
      `z.open=${mo.sel.toFixed(2)} (цель ${mo.want.toFixed(2)})`,
    );
    await page.evaluate(() => window.faceRig.setMouth(null));
    await settle(page, "faceRig", 1.6);
    const ms = await openZ(page);
    record(
      "Мила: без речи рот возвращается к покою (z ≤ 0.4)",
      ms.sel <= 0.4,
      `z.open=${ms.sel.toFixed(2)}`,
    );

    // Моргание: blink() обязан довести выбор до кадров с закрытыми глазами.
    // Считаем выборы в stats (моргание короткое, опросом его легко пропустить).
    const b0 = await page.evaluate(() => window.faceRig.stats.blinkPicks);
    await page.evaluate(() => window.faceRig.blink());
    const btrace = [];
    let blinkPicks = b0;
    for (let i = 0; i < 30; i++) {
      const s = await page.evaluate(() => {
        const r = window.faceRig;
        return {
          n: r.stats.blinkPicks,
          z: +r.zCur[4].toFixed(2),
          e: +r.bank.zs[r.cur * r.bank.dims.length + 4].toFixed(2),
          bt: +r.blinkT.toFixed(2),
        };
      });
      blinkPicks = s.n;
      btrace.push(`${s.bt}/${s.z}/${s.e}`);
      if (blinkPicks > b0) break;
      await page.waitForTimeout(40);
    }
    record(
      "Мила: моргание выбирает кадр закрытых глаз",
      blinkPicks > b0,
      `${blinkPicks - b0} выборов; blinkT/zЦель/zКадр: ${btrace.slice(0, 12).join(" ")}`,
    );

    // финальный честный замер: трасса yaw по ходу симуляции одним циклом
    const path = await page.evaluate(async () => {
      const rig = window.faceRig;
      window.faceAgent.setHeld("calm");
      window.faceAgent.setPhase("idle");
      await new Promise((done) => {
        const t0 = rig.time;
        const poll = () => (rig.time - t0 >= 1.4 ? done(null) : setTimeout(poll, 80));
        poll();
      });
      const start = rig.pose.yaw;
      window.faceAgent.setHeld(null);
      window.faceAgent.setPhase("thinking");
      const t0 = rig.time;
      const track = [];
      await new Promise((done) => {
        const poll = () => {
          track.push([rig.time - t0, rig.pose.yaw]);
          rig.time - t0 >= 3 ? done(null) : setTimeout(poll, 60);
        };
        poll();
      });
      return { start, track };
    });
    {
      const { start, track } = path;
      const finish = track[track.length - 1][1];
      const span = finish - start;
      let t = -1;
      for (const [dt, y] of track) {
        if ((y - start) / span >= 0.9) { t = dt; break; }
      }
      record("Мила: поза доходит до 90% быстрее 0.85 c (баллистика)", t >= 0 && t <= 0.85, `t90=${t.toFixed(2)} c, шаг ${(span * 57.3).toFixed(1)}°`);
    }

    // Активное слушание: пока «говорит» собеседник (поток interim-текста),
    // агент обязан кивать. Включаем флаг заглушки — interim шлёт стаб, фазу
    // и userActivity ставит само приложение (тот же путь, что на живой речи).
    // Счётчик/stats — не пиксели: детерминированно.
    await page.evaluate(() => {
      window.__talk = true;
    });
    const nods = await page.evaluate(async () => {
      const rig = window.faceRig;
      // прогрев: выводим из thinking (после замера позы) и ждём, пока interim
      // поднимет фазу и она застынет в listening (interim сам из thinking
      // фазу не двигает — это осознанное поведение useAgent)
      let stable = 0;
      for (let i = 0; i < 40 && stable < 3; i++) {
        window.faceAgent.setHeld(null);
        window.faceAgent.setPhase("listening");
        await new Promise((r) => setTimeout(r, 150));
        stable = window.faceAgent.phase() === "listening" ? stable + 1 : 0;
      }
      const n0 = rig.stats.nods;
      const t0 = rig.time;
      const trace = [];
      let lastSample = 0;
      while (rig.time - t0 < 9) {
        if (rig.time - t0 - lastSample >= 0.5) {
          lastSample = rig.time - t0;
          trace.push(
            `${(rig.time - t0).toFixed(1)}:${rig.mood[0]}/${window.faceAgent.shown()[0]}/${window.faceAgent.phase()[0]}`,
          );
        }
        await new Promise((r) => setTimeout(r, 120));
      }
      return {
        nods: rig.stats.nods - n0,
        ack: +rig.nextAck.toFixed(2),
        talk: +(rig.time - rig.userTalkT).toFixed(2),
        trace: trace.join(" "),
      };
    });
    await page.evaluate(() => {
      window.__talk = false;
    });
    record(
      "Мила: слушая кивает (≥1 микрокивок за 9 c речи)",
      nods.nods >= 1,
      `${nods.nods} (ack=${nods.ack}, talk=${nods.talk}; ${nods.trace})`,
    );
  }

  record("нет ошибок страницы", errors.length === 0, errors.slice(0, 2).join(" | ").slice(0, 240));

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
