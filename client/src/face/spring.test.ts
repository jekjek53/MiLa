import { describe, expect, it } from "vitest";
import { springProgress, springStep, type Spring } from "./spring";

describe("springStep — баллистический переход", () => {
  it("критическая пружина доходит до цели и не колеблется", () => {
    let s: Spring = { x: 0, v: 0 };
    let peak = -1;
    let prev = 0;
    for (let i = 0; i < 600; i++) {
      s = springStep(s, 1, 6, 1, 1 / 60);
      if (s.x < prev - 1e-9) peak = 1; // знак поменялся — значит есть колебание
      prev = s.x;
    }
    expect(peak).toBe(-1);
    expect(s.x).toBeCloseTo(1, 6);
  });
  it("недодемпфированная даёт перелёт (живость), но гаснет", () => {
    let s: Spring = { x: 0, v: 0 };
    let over = 0;
    for (let i = 0; i < 400; i++) {
      s = springStep(s, 1, 6, 0.72, 1 / 60);
      over = Math.max(over, s.x - 1);
    }
    expect(over).toBeGreaterThan(0.02);
    expect(s.x).toBeCloseTo(1, 3);
  });
  it("быстрее экспоненты той же «скорости» на 90% пути", () => {
    // старый ease(rate=2.2): 90% за ln(10)/2.2 = 1.05 c
    const exp90 = Math.log(10) / 2.2;
    expect(springProgress(exp90, 5.5, 0.72)).toBeGreaterThan(0.98);
    expect(springProgress(0.55, 5.5, 0.72)).toBeGreaterThan(0.9);
  });
  it("стабильна на низком fps (swiftshader ~7 кадров/с)", () => {
    let s: Spring = { x: 0, v: 0 };
    for (let i = 0; i < 120; i++) s = springStep(s, 1, 15, 0.72, 1 / 7);
    expect(Number.isFinite(s.x) && Number.isFinite(s.v)).toBe(true);
    expect(s.x).toBeCloseTo(1, 4);
  });
  it("нулевой шаг не меняет состояние", () => {
    const s = springStep({ x: 0.3, v: 2 }, 1, 9, 0.8, 0);
    expect(s.x).toBeCloseTo(0.3, 12);
    expect(s.v).toBeCloseTo(2, 12);
  });
});
