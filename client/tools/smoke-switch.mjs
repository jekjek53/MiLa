#!/usr/bin/env node
/**
 * Смоук-тест переключения персонажей: Мила -> Вера -> Мила.
 *
 *   npm run smoke:switch
 *   SMOKE_URL=http://127.0.0.1:5199 npm run smoke:switch
 *
 * Отделён от smoke.mjs потому что это самый дорогой контур: при смене
 * персонажа снимается один риг и грузятся ассеты второго (WebGL-текстуры
 * Веры — несколько мегабайт), а проверяет он только проводку состояния —
 * что хэндл переключился на живой риг и что WebGL в этом браузере рисуется.
 *
 * Ровно здесь тонут две ловушки из smoke-lib.mjs: пустой readback WebGL-канваса
 * (поэтому сравниваем скриншоты) и хэндл умершего рига после смены персонажа
 * (поэтому зануляем window.faceRig/robotRig перед переключением).
 */

import {
  BASE_KB,
  changed,
  openPage,
  record,
  rigTurns,
  selectCharacter,
  settle,
  shot,
  mouthCavity,
  startServer,
  summary,
  waitForRig,
} from "./smoke-lib.mjs";

async function main() {
  const server = await startServer();
  const { browser, page, errors } = await openPage(server.url);

  const milaReady = await waitForRig(page, "faceRig");
  const milaBank = await page.evaluate(() => window.faceRig?.bank?.frames?.length ?? 0);
  record("Мила: риг стартовый (банк кадров)", milaReady && milaBank >= 900, `кадров ${milaBank}`);

  const veraReady = await selectCharacter(page, "вера", "faceRig");
  record("Вера: риг поднялся после переключения", veraReady);
  // «сменился риг» = сменился рендер (банк кадров -> mesh-бандл Веры),
  // а не наличие окна: старый инстанс переписывается конструктором
  const swapped = await page.evaluate(() => ({
    bundle: window.faceRig?.bundle?.id ?? null,
    bank: window.faceRig?.bank?.frames?.length ?? 0,
    disposed: window.faceRig?.dead ?? null,
    robot: !!window.robotRig,
  }));
  record(
    "переключение сменило рендер рига",
    swapped.bundle === "vera" && swapped.bank === 0,
    `bundle=${swapped.bundle} bank=${swapped.bank} robotRig=${swapped.robot}`,
  );

  if (veraReady) {
    const a = await shot(page, "vera-calm");
    record("Вера: WebGL-канвас рисуется", a.kb > BASE_KB, `${a.kb} КБ`);
    // одна поза вместо трёх: геометрия поворота покрыта unit-тестами,
    // здесь важен сам факт, что риг Веры доживает до кадра
    await rigTurns(page, "faceRig", "Вера", [["think", "thinking", 6]]);
    const b = await shot(page, "vera-think");
    record("Вера: картинка меняется между позами", changed(a, b), `${a.kb} -> ${b.kb} КБ`);
    // «чёрный рот»: у Веры LUT-клетки открытого рта темнее, чем у Милы, и если
    // проход полости рта отключить, между губами вырастает чёрная дыра
    // (проверено: полость 45.1 против 76.4 на HEAD).
    await page.evaluate(() => {
      window.faceRig.setChannel("open", 0.8);
      window.faceRig.setMouth({ open: 0.8, wide: 0.1, pucker: 0, press: 0, upperLip: 0 });
    });
    await settle(page, "faceRig", 1.4);
    const cav = await mouthCavity(page);
    record("Вера: полость рта не чёрная дыра", !!cav && cav.cavity.mean >= 70 && cav.cavity.dark <= 42, cav ? `средняя ${cav.cavity.mean}, тёмных ${cav.cavity.dark}%` : "bitmap не читается");
    await page.evaluate(() => {
      window.faceRig.setChannel("open", 1);
      window.faceRig.setMouth({ open: 1, wide: 0.1, pucker: 0, press: 0, upperLip: 0 });
    });
    await settle(page, "faceRig", 1.4);
    const full = await mouthCavity(page);
    record("Вера: в открытом рту видны зубы", !!full && full.teeth.p95 >= 105 && full.cavity.mean >= 55, full ? `верх полости p95 ${full.teeth.p95}, средняя полости ${full.cavity.mean}` : "bitmap не читается");
  }

  const back = await selectCharacter(page, "мила", "faceRig");
  const backBank = await page.evaluate(() => window.faceRig?.bank?.frames?.length ?? 0);
  record("обратно на Милу переключается", back && backBank >= 900, `кадров ${backBank}`);
  if (back) {
    const c = await shot(page, "mila-after-switch");
    record("Мила после обратного переключения рисует кадр", c.kb > BASE_KB, `${c.kb} КБ`);
  }

  record(
    "переключение не порождает ошибок страницы",
    errors.length === 0,
    errors.slice(0, 2).join(" | ").slice(0, 240),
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
    record("смоук переключения завершился без исключения", false, String(e).slice(0, 300));
    process.exitCode = 1;
  });
