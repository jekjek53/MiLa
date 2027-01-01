import { describe, expect, it } from "vitest";

import {
  echoScore,
  isBargeIn,
  isEchoReply,
  isRepeatBurst,
  isVerbatimRun,
  normalize,
  spokenPrefix,
} from "./bargeIn";

const SPOKEN =
  "Конечно, давай разберёмся. Сначала посмотрим, что именно там произошло с заказом.";

describe("echoScore — похожесть на эхо озвучки", () => {
  it("узнаёт дословное эхо последних слов", () => {
    expect(echoScore("посмотрим что именно там произошло с", SPOKEN)).toBeGreaterThan(0.9);
  });

  it("пустая строка — не пользовательская реплика", () => {
    expect(echoScore("", SPOKEN)).toBe(1);
    expect(echoScore("   ...  ", SPOKEN)).toBe(1);
  });

  it("не считает эхом другую тему", () => {
    expect(echoScore("выключи свет на кухне и поставь таймер", SPOKEN)).toBeLessThan(0.2);
  });

  it("регистр, ё и пунктуация не влияют", () => {
    expect(echoScore("ЕЩЁ РАЗ: посмотрим!", "ещё раз посмотрим")).toBe(1);
    expect(normalize("Ёлка, ЁЛКА ёлка")).toEqual(["елка", "елка", "елка"]);
  });

  it("окно хвоста: совпадение с началом длинной реплики эхом не считается", () => {
    const long = "Очень длинный ответ агента, в начале которого было слово таймер, " + "а дальше много текста ".repeat(6);
    expect(echoScore("поставь таймер", long)).toBeLessThan(0.6);
  });
});

describe("isBargeIn — решение прервать речь", () => {
  it("эхо из динамиков не прерывает", () => {
    expect(isBargeIn("сначала посмотрим что именно там", SPOKEN)).toBe(false);
  });

  it("реальная реплика прерывает", () => {
    expect(isBargeIn("постой, я хотел спросить про другое", SPOKEN)).toBe(true);
  });

  it("слово-команда работает одиночным словом", () => {
    for (const word of ["стоп", "Постой!", "хватит", "stop"]) {
      expect(isBargeIn(word, SPOKEN)).toBe(true);
    }
  });

  it("случайное одиночное слово не прерывает", () => {
    expect(isBargeIn("мм", SPOKEN)).toBe(false);
    expect(isBargeIn("КОНЕЧНО", SPOKEN)).toBe(false);
  });

  it("пустота не прерывает", () => {
    expect(isBargeIn("", SPOKEN)).toBe(false);
    expect(isBargeIn("  ,.;  ", SPOKEN)).toBe(false);
  });

  it("до начала озвучки любая фраза считается репликой", () => {
    expect(isBargeIn("как дела", "")).toBe(true);
  });

  it("дозволь перебивать короче двух слов, если порог задан", () => {
    expect(isBargeIn("таймер десять минут", SPOKEN, { minWords: 2 })).toBe(true);
    expect(isBargeIn("таймер", SPOKEN, { minWords: 1 })).toBe(false);
  });

  it("повтор чужих слов намеренно не прерывает — это плата за эхо-фильтр", () => {
    expect(isBargeIn("что именно там произошло", SPOKEN)).toBe(false);
  });
});

describe("isVerbatimRun — эхо, которое ещё не отмечено как произнесённое", () => {
  const REPLY =
    "Привет! Это Мила. Спрашивай что угодно — про погоду, про файлы, про жизнь.";

  it("узнаёт кусок реплики, идущий подряд", () => {
    expect(isVerbatimRun("это мила спрашивай что угодно", REPLY)).toBe(true);
    expect(isVerbatimRun("про погоду про файлы", REPLY)).toBe(true);
  });

  it("прощает одно проглоченное распознаванием слово", () => {
    expect(isVerbatimRun("спрашивай что про погоду", REPLY)).toBe(true);
  });

  it("реплика человека подстрокой её ответа не бывает", () => {
    expect(isVerbatimRun("выключи свет на кухне", REPLY)).toBe(false);
    expect(isVerbatimRun("постой я хотел спросить про другое", REPLY)).toBe(false);
  });

  it("двум словам пропуск не разрешается: случайное совпадение не эхо", () => {
    expect(isVerbatimRun("вопрос погода", REPLY)).toBe(false);
    expect(isVerbatimRun("про жизнь", REPLY)).toBe(true);
  });

  it("последнее слово может прийти обрезанным на паузе", () => {
    // Так распознавание и режет: «с наступившим» → «с насту», «запомню» → «запо»
    expect(isVerbatimRun("это ми", REPLY)).toBe(true);
    expect(isVerbatimRun("с насту", "С наступившим Новым годом, Мила на связи!")).toBe(true);
    expect(isVerbatimRun("ладно запо", "Ладно, запомню.")).toBe(true);
    expect(isVerbatimRun("спасибо ж", "Спасибо, Женя, и тебе с Новым годом!")).toBe(true);
  });

  it("обрезка последнего слова не делает эхом чужую фразу", () => {
    expect(isVerbatimRun("это вы", REPLY)).toBe(false);
    expect(isVerbatimRun("выключи с", REPLY)).toBe(false);
    expect(isVerbatimRun("с насту", REPLY)).toBe(false);
  });
});

describe("самопрерывание: регрессия на Edge/Edgle без boundary-событий", () => {
  // Ровно этот случай ломал разговор: голос из колонок опаздывает за
  // таймлайном, spokenSoFar отстаёт, и последние 14 слов не содержат того,
  // что микрофон уже слышит. Без reply-эталона это «перебивание».
  const REPLY = "Конечно, давай разберёмся. Сначала посмотрим, что именно там произошло с заказом.";
  const LAGGED = "Конечно, давай"; // таймлайн сильно отстаёт от голоса

  it("перебивание не срабатывает на собственную фразу", () => {
    expect(isBargeIn("сначала посмотрим что именно там", LAGGED)).toBe(true); // старое поведение
    expect(isBargeIn("сначала посмотрим что именно там", LAGGED, { reply: REPLY })).toBe(false);
  });

  it("команду «стоп» эхо-фильтр не глушит", () => {
    expect(isBargeIn("стоп", LAGGED, { reply: REPLY })).toBe(true);
  });

  it("настоящая реплика проходит и с эталоном", () => {
    expect(isBargeIn("постой, у меня другой вопрос", LAGGED, { reply: REPLY })).toBe(true);
  });

  it("хвост озвучки, пришедший уже в idle, не уходит как ход пользователя", () => {
    expect(isEchoReply("что именно там произошло с заказом", LAGGED)).toBe(false); // старое поведение
    expect(isEchoReply("что именно там произошло с заказом", LAGGED, { reply: REPLY })).toBe(true);
  });
});

describe("isEchoReply — хвост озвучки, пришедший в микрофон уже в idle", () => {
  const TAIL =
    "Напишите мне или поговорите со мной голосом, я на связи весь день.";

  it("хвост собственной реплики не должен становиться ходом", () => {
    expect(isEchoReply("поговорите со мной голосом я на связи", TAIL)).toBe(true);
  });

  it("новая тема пользователя проходит", () => {
    expect(isEchoReply("расскажи про погоду завтра", TAIL)).toBe(false);
  });

  it("одиночное слово не считается эхом, даже если оно в реплике", () => {
    expect(isEchoReply("голосом", TAIL)).toBe(false);
    expect(isEchoReply("привет", "Привет! Рад вас слышать.")).toBe(false);
  });

  it("хвост, обрезанный распознаванием посреди слова, тоже эхо", () => {
    expect(isEchoReply("поговорите со м", "", { reply: TAIL })).toBe(true);
    expect(isEchoReply("я на связ", "", { reply: TAIL })).toBe(true);
    expect(isEchoReply("расскажи шутку", "", { reply: TAIL })).toBe(false);
  });

  it("до первой озвучки фильтр ничего не отсекает", () => {
    expect(isEchoReply("расскажи шутку", "")).toBe(false);
  });
});

describe("isRepeatBurst — один и тот же вопрос дважды подряд это петля", () => {
  const t0 = 1_000_000;
  const Q = "назови столицу франции";

  it("повтор того же текста внутри окна — петля", () => {
    expect(isRepeatBurst(Q, Q, t0, t0 + 3000)).toBe(true);
    expect(isRepeatBurst(Q, Q, t0, t0 + 7999)).toBe(true);
  });

  it("за пределами окна человек мог спросить заново", () => {
    expect(isRepeatBurst(Q, Q, t0, t0 + 8001)).toBe(false);
  });

  it("другой текст — новый ход, какой бы ни был источник", () => {
    expect(isRepeatBurst("а теперь про гравитацию", Q, t0, t0 + 1000)).toBe(false);
  });

  it("одиночное слово не фильтруем — «да» можно сказать дважды", () => {
    expect(isRepeatBurst("да", "да", t0, t0 + 1000)).toBe(false);
    expect(isRepeatBurst("угу", "угу", t0, t0 + 1000)).toBe(false);
  });

  it("до первой отправки фильтр молчит", () => {
    expect(isRepeatBurst(Q, "", 0, t0)).toBe(false);
  });
});

describe("spokenPrefix — что уже прозвучало", () => {
  it("склеивает пройденные сегменты и префикс текущего", () => {
    expect(spokenPrefix(["абвгде", "жизнь"], 1, 3)).toBe("абвгде жиз");
  });

  it("на нулевом символе возвращает пустоту", () => {
    expect(spokenPrefix(["привет мир"], 0, 0)).toBe("");
  });

  it("не падает на выходе за границы", () => {
    expect(spokenPrefix(["а"], 5, 100)).toBe("а");
    expect(spokenPrefix([], 0, 0)).toBe("");
  });
});
