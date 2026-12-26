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
  mouthCavity,
  startServer,
  summary,
  waitForRig,
  OUT,
} from "./smoke-lib.mjs";
import { groupStats } from "./pngstats.mjs";
import { join } from "node:path";
import { writeFileSync } from "node:fs";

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
  // «риг инициализирован» не значит «риг живой»: после HMR/StrictMode в
  // window.faceRig может висеть утилизированный инстанс с остановленным rAF —
  // тогда все замеры позы/мимики дают 0.0 и тест выглядит как поломка рига.
  const loopAlive = await page.evaluate(
    () =>
      new Promise((done) => {
        const t0 = window.faceRig.time, n0 = window.faceRig.prog ? 1 : 0;
        setTimeout(() => done(window.faceRig.time > t0 + 0.2 && n0 === 1), 1200);
      }),
  );
  record("Мила: цикл анимации крутится (риг не утилизирован)", loopAlive, `time ${await page.evaluate(() => +window.faceRig.time.toFixed(1))}, программа ${await page.evaluate(() => !!window.faceRig.prog)}`);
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

    // «Чёрный рот». Группа рта в покое — это шов по линии смыкания губ (её
    // намеренно кладёт на seam build_face_rig), а при открытии цели `open`
    // раскрывают её до кантура губ кадра aa: 284 px² -> 5679 px² у Милы. Если
    // раскрытие пропадёт, полость перестанет закрываться пластиной и под mesh
    // высветится дыра. Бокс считается и в покое, и с целью open.
    const mouthGeo = await page.evaluate(() => {
      const rig = window.faceRig.bundle.rig, v = [...new Set(rig.mouth)], P = rig.pos, O = rig.targets.open;
      const cb = rig.crop.mouth, ref = (cb[2] - cb[0]) * (cb[3] - cb[1]);
      const ext = (arr) => {
        let a = Infinity, z = -Infinity;
        for (const q of arr) { if (!(q < a)) continue; }
        for (let q of arr) { if (q < a) a = q; if (q > z) z = q; }
        return [a, z];
      };
      const bbox = (add) => {
        const [x0, x1] = ext(v.map((i) => P[i * 2] + (add ? O[i * 2] : 0)));
        const [y0, y1] = ext(v.map((i) => P[i * 2 + 1] + (add ? O[i * 2 + 1] : 0)));
        return Number.isFinite(x0 + x1 + y0 + y1) ? (x1 - x0) * (y1 - y0) : -1;
      };
      return { rest: bbox(false) / ref, open: bbox(true) / ref, verts: v.length, hasLut: !!rig.lut };
    });
    record(
      "Мила: группа рта раскрывается вместе с челюстью",
      mouthGeo.hasLut && mouthGeo.open >= 0.1 && mouthGeo.open >= mouthGeo.rest * 3,
      `вершин ${mouthGeo.verts}, bbox ${(mouthGeo.rest * 100).toFixed(1)}% бокса в покое -> ${(mouthGeo.open * 100).toFixed(1)}% при open=1`,
    );
    // яркость рта в боксе LUT — по первоисточнику: клетка «open» в lut.jpg имеет
    // среднюю 101.9 в тех же координатах, падение на треть и есть «чёрный рот»
    const boxNorm = await page.evaluate(() => {
      const rig = window.faceRig.bundle.rig, b = rig.lut ? rig.lut.box : rig.crop.mouth;
      return [b[0] / rig.size[0], b[1] / rig.size[1], (b[2] - b[0]) / rig.size[0], (b[3] - b[1]) / rig.size[1]];
    });
    const mouthShot = async (tag, open) => {
      await clear();
      await page.evaluate((o) => {
        window.faceRig.setChannel("open", o);
        window.faceRig.setMouth({ open: o, wide: 0.15, pucker: 0, press: 0, upperLip: 0 });
      }, open);
      await settle(page, "faceRig", 1.4);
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
      if (url.startsWith("ERR:")) return null;
      const file = join(OUT, `${tag}.png`);
      writeFileSync(file, Buffer.from(url.slice(url.indexOf(",") + 1), "base64"));
      return groupStats(file, boxNorm);
    };
    const mOpen = await mouthShot("mouth-open", 0.6);
    record("Мила: открытый рот не темнее фотографии рта", !!mOpen && mOpen.mean >= 84 && mOpen.dark <= 20, mOpen ? `средняя ${mOpen.mean}, тёмных ${mOpen.dark}%, светлых ${mOpen.bright}%` : "bitmap не читается");
    const cavM = await mouthCavity(page);
    record("Мила: полость рта не чёрная дыра", !!cavM && cavM.cavity.mean >= 70 && cavM.cavity.dark <= 42, cavM ? `средняя ${cavM.cavity.mean}, тёмных ${cavM.cavity.dark}%` : "bitmap не читается");
    // полностью открыт: в верхней полосе полости обязан быть светлый зубной ряд.
    // Синтетическая пластина давала p95 73 (Мила) и 98 (Вера), фотография — 114 и 137
    await page.evaluate(() => {
      window.faceRig.setChannel("open", 1);
      window.faceRig.setMouth({ open: 1, wide: 0.15, pucker: 0, press: 0, upperLip: 0 });
    });
    await settle(page, "faceRig", 1.4);
    const full = await mouthCavity(page);
    record("Мила: в открытом рту видны зубы", !!full && full.teeth.p95 >= 105 && full.cavity.mean >= 55, full ? `верх полости p95 ${full.teeth.p95}, средняя полости ${full.cavity.mean}` : "bitmap не читается");
    const mShut = await mouthShot("mouth-shut", 0);
    record("Мила: закрытый рот не затемнён пластиной зубов", !!mShut && mShut.mean >= 90 && mShut.dark <= 12, mShut ? `средняя ${mShut.mean}, тёмных ${mShut.dark}%` : "bitmap не читается");
    await clear();
    await page.evaluate(() => window.faceRig.setMouth(null));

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
