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

  const ready = await waitForRig(page, "robotRig");
  record("Мила: риг инициализирован", ready);
  if (ready) {
    const a = await shot(page, "mila-calm");
    record("Мила: кадр не пустой", a.kb > BASE_KB, `${a.kb} КБ`);
    await rigTurns(page, "robotRig", "Мила", PHASES_FULL);
    const b = await shot(page, "mila-think");
    record("Мила: картинка меняется между позами", changed(a, b), `${a.kb} -> ${b.kb} КБ`);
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
