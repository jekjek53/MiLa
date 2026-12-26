#!/usr/bin/env node
/**
 * Смоук-тест клиента (быстрый контур): приложение открывается, риг Милы живой,
 * кадр непустой, голова поворачивается вслед за фазой разговора.
 *
 *   npm run smoke
 *   SMOKE_URL=http://127.0.0.1:5199 npm run smoke   — по уже поднятому dev-серверу
 *
 * Переключение персонажей вынесено в smoke-switch.mjs: оно поднимает второй риг
 * и заново грузит ассеты, то есть в несколько раз дороже всего остального.
 * Общая часть и причины, по которым проверять надо именно так, — в smoke-lib.mjs.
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

async function main() {
  const server = await startServer();
  if (!(await fetch(server.url).then((r) => r.ok, () => false))) {
    record("страница недоступна", false, server.url);
    server.kill();
    return summary();
  }

  const { browser, page, errors } = await openPage(server.url);
  record("страница собрана: канвас и переключатель персонажей", true);

  // Мила на mesh-риге: бандл собирается из src/assets/mila, окно — faceRig
  const ready = await waitForRig(page, "faceRig");
  const identity = await page.evaluate(() => ({
    bundle: window.faceRig?.bundle?.id ?? null,
    channels: window.faceRig?.channels?.length ?? 0,
  }));
  record("Мила: риг инициализирован", ready, `бандл ${identity.bundle}, каналов ${identity.channels}`);
  if (ready) {
    const a = await shot(page, "mila-calm");
    record("Мила: кадр не пустой", a.kb > BASE_KB, `${a.kb} КБ`);
    await rigTurns(page, "faceRig", "Мила", PHASES_FULL);
    const b = await shot(page, "mila-think");
    record("Мила: картинка меняется между позами", changed(a, b), `${a.kb} -> ${b.kb} КБ`);

    // Мимика: канал обязан дождаться сетки. По скриншотам это не проверить —
    // лицо непрерывно дышит, два кадра различаются всегда; читаем rest. Ждём по
    // времени симуляции: на swiftshader rAF идёт ~7 кадров/с. Моргание на время
    // замеров глушится (nextBlink — private только для TypeScript): случайное
    // моргание внутри окна замера давало «browUp 21.5 px» на цели, урезанной до
    // 2%, — тест был зелёным на мёртвой цели.
    const arm = () =>
      page.evaluate(() => {
        window.faceRig.blinkT = -1;
        window.faceRig.nextBlink = 1e9;
      });
    const snap = () => page.evaluate(() => Array.from(window.faceRig.rest));
    const clear = () =>
      page.evaluate(() => {
        for (const c of window.faceRig.channels) window.faceRig.setChannel(c, null);
      });
    const floor = { open: 8, smile: 4, browUp: 3, pucker: 8 };
    // LUT: канал обязан выбирать правильную фотографию губ. Argmax весов —
    // по ИМЕНИ состояния (не по индексу), поэтому перестановка клеток в
    // rig.json тест не ломает, а рассогласование имя→фото — ломает.
    const lutWant = { open: "aa", smile: "smile", browUp: "rest", pucker: "pucker" };
    for (const [ch, min] of Object.entries(floor)) {
      await clear();
      await settle(page, "faceRig", 0.9);
      await arm();
      const a0 = await snap();
      const moved = await page.evaluate((c) => {
        const rig = window.faceRig.bundle.rig;
        const t = rig.targets[c];
        let k = 0;
        for (let i = 0; i < rig.count; i++) if (Math.hypot(t[2 * i], t[2 * i + 1]) > 0.5) k++;
        return k;
      }, ch);
      await page.evaluate((c) => window.faceRig.setChannel(c, 1), ch);
      await settle(page, "faceRig", 1.3);
      await arm();
      const a1 = await snap();
      let peak = 0;
      for (let i = 0; i < a0.length; i++) peak = Math.max(peak, Math.abs(a1[i] - a0[i]));
      record(
        `Мила: канал «${ch}» двигает сетку (≥${min} px, опора ${moved} вершин)`,
        peak >= min && moved >= 20,
        `${peak.toFixed(1)} px`,
      );
      const argmax = await page.evaluate(() => {
        const w = Array.from(window.faceRig.lutWeights());
        const st = window.faceRig.lutStates;
        let k = 0;
        for (let i = 1; i < st.length; i++) if (w[i] > w[k]) k = i;
        return st[k];
      });
      record(`Мила: LUT на «${ch}» берёт клетку «${lutWant[ch]}»`, argmax === lutWant[ch], `факт ${argmax}`);
    }
    // гибрид: открытый рот запрещает закрытогубые клетки, даже если трубочка
    // задана на максимум — иначе «У» посреди слова выглядело бы закрытым ртом
    await page.evaluate(() => {
      window.faceRig.setChannel("open", 1);
      window.faceRig.setChannel("pucker", 1);
    });
    await settle(page, "faceRig", 1.3);
    const mix = await page.evaluate(() => {
      const w = Array.from(window.faceRig.lutWeights());
      const st = window.faceRig.lutStates;
      let k = 0;
      for (let i = 1; i < st.length; i++) if (w[i] > w[k]) k = i;
      return [st[k], w[st.indexOf("pucker")]];
    });
    record("Мила: открытый рот гасит закрытогубые клетки", mix[0] === "aa" && mix[1] < 0.1, `${mix[0]}, pucker=${mix[1].toFixed(2)}`);

    await clear();
    await settle(page, "faceRig", 0.9);
    const before = await snap();
    await page.evaluate(() => window.faceRig.blink());
    await settle(page, "faceRig", 0.1);
    const during = await snap();
    let bl = 0;
    for (let i = 0; i < before.length; i++) bl = Math.max(bl, Math.abs(during[i] - before[i]));
    record("Мила: моргание двигает сетку (≥2 px)", bl >= 2, `${bl.toFixed(1)} px`);
  }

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
    // агент обязан кивать. Счётчик/stats — не пиксели: детерминированно.
    const nods = await page.evaluate(async () => {
      const rig = window.faceRig;
      window.faceAgent.setHeld(null);
      window.faceAgent.setPhase("listening");
      const n0 = rig.stats.nods;
      const t0 = rig.time;
      while (rig.time - t0 < 9) {
        rig.userActivity(); // собеседник ещё говорит
        await new Promise((r) => setTimeout(r, 120));
      }
      return rig.stats.nods - n0;
    });
    record("Мила: слушая кивает (≥1 микрокивок за 9 c речи)", nods >= 1, `${nods}`);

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
