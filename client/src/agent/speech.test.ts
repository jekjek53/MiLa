import { describe, expect, it } from "vitest";

import { chunkText } from "./speech";

/** Хвосты частей обязаны склеиваться в исходную фразу без потерь: на них
 *  держится и таймлайн рта (offset `part.start` + charIndex из события). */
function rejoin(parts: { start: number; text: string }[], text: string) {
  const stitched = parts.map((p) => text.slice(p.start, p.start + p.text.length)).join("");
  return stitched.replace(/\s+/g, " ").trim();
}

describe("chunkText: фраза на очереди speechSynthesis", () => {
  it("короткую фразу не режет", () => {
    const parts = chunkText("Привет, чем помочь?");
    expect(parts).toHaveLength(1);
    expect(parts[0]).toEqual({ start: 0, text: "Привет, чем помочь?" });
  });

  it("режет по границам предложений, начало каждой части — в исходном тексте", () => {
    const text = "Первое предложение целиком. Второе тоже достаточно длинное, но своё! Третье.";
    const parts = chunkText(text);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(text.startsWith(p.text, p.start)).toBe(true);
    expect(rejoin(parts, text)).toBe(text);
  });

  it("длинное без остановки предложение режется по запятым и не больше лимита", () => {
    const text = "слово,".repeat(120) + "конец";
    const parts = chunkText(text, 160);
    expect(parts.length).toBeGreaterThan(2);
    for (const p of parts) expect(p.text.length).toBeLessThanOrEqual(160);
    expect(rejoin(parts, text)).toBe(text);
  });

  it("пустая строка и одни знаки препинания не дают очередей", () => {
    expect(chunkText("")).toEqual([]);
    expect(chunkText("   ")).toEqual([]);
  });

  it("повторяющееся предложение не сдвигает offsets", () => {
    const text = "Вот так. Вот так. А теперь другое предложение подлиннее, чтобы точно разрезать.";
    const parts = chunkText(text, 20);
    for (const p of parts) expect(text.startsWith(p.text, p.start)).toBe(true);
  });
});
