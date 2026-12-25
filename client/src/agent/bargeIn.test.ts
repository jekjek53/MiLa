import { describe, expect, it } from "vitest";

import { echoScore, isBargeIn, normalize, spokenPrefix } from "./bargeIn";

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
