import { describe, expect, it } from "vitest";
import {
  desiredZ,
  DIM,
  frameZ,
  matchError,
  pick,
  prepare,
  type Bank,
} from "./bankSelector";
import { MOODS } from "./expressions";

/** Мини-банк: 7 кадров, шкала как в bank_build (center=0, scale=1 → z=v). */
const bank = (): ReturnType<typeof prepare> =>
  prepare({
    dims: ["open", "width", "lift", "asym", "eye", "brow", "yaw", "pitch", "roll"],
    size: [896, 1200],
    center: [0, 0, 0, 0, 0, 0, 0, 0, 0],
    scale: [1, 1, 1, 1, 1, 1, 1, 1, 1],
    frames: [
      { f: "a.webp", src: "m", i: 0, v: [0, 0, 0, 0, 0, 0, 0, 0, 0] },
      { f: "b.webp", src: "m", i: 1, v: [1, 0, 0, 0, 0, 0, 0, 0, 0] },
      { f: "c.webp", src: "m", i: 2, v: [0, 0, 0, 0, 0, 1, 0, 0, 0] },
      { f: "d.webp", src: "m", i: 3, v: [0, 0, 0, 0, 0, 0, 1, 0, 0] },
      { f: "e.webp", src: "m", i: 4, v: [2, 0, 0, 0, 0, 0, 0, 0, 0] },
      { f: "f.webp", src: "m", i: 5, v: [0, 0, 0, 0, 0, 2, 0, 0, 0] },
      { f: "g.webp", src: "m", i: 6, v: [0, 0, 0, 0, 0, 0, 0, 0, 0] },
    ],
  } satisfies Bank);

const base = {
  mood: "calm" as const,
  mouth: null,
  pose: { yaw: 0, pitch: 0, roll: 0 },
  blink: 0,
  nod: 0,
  lift: 0,
  drift: [0, 0, 0] as [number, number, number],
};

describe("desiredZ", () => {
  it("покой — нули на всех осях (медиана референса)", () => {
    const z = desiredZ({ ...base, mood: "calm" });
    // у calm есть smile 0.12 — лёгкий подъём уголков, остальное ноль
    expect(z[DIM.open]).toBeCloseTo(0, 5);
    expect(z[DIM.brow]).toBeCloseTo(0, 5);
    expect(z[DIM.lift]).toBeCloseTo(0.12, 5);
    expect(Math.abs(z[DIM.yaw])).toBeLessThan(0.2);
  });

  it("surprise: брови к краю референса, рот открыт, веки выше", () => {
    const z = desiredZ({ ...base, mood: "surprise" });
    expect(z[DIM.brow]).toBeCloseTo(MOODS.surprise.channels.browUp!, 5);
    expect(z[DIM.eye]).toBeCloseTo(0.9 * 0.8, 5);
    // open 0.2 минус трубочка pucker 0.2*0.3 — рот при удивлении приоткрыт
    expect(z[DIM.open]).toBeCloseTo(0.2 - 0.2 * 0.3, 5);
  });

  it("серьёз: брови вниз, поза yaw делится на максимум таблицы", () => {
    const z = desiredZ({ ...base, mood: "serious", pose: MOODS.serious.pose });
    expect(z[DIM.brow]).toBeCloseTo(-0.9, 5);
    expect(z[DIM.yaw]).toBeCloseTo(MOODS.serious.pose.yaw / 0.19, 5);
  });

  it("речь: открытость рта идёт из виземы, а не из муда", () => {
    const z = desiredZ({
      ...base,
      mood: "serious",
      mouth: { open: 0.8, wide: 0.2, pucker: 0, press: 0, upperLip: 0 },
    });
    expect(z[DIM.open]).toBeCloseTo(0.8, 5);
    expect(z[DIM.width]).toBeCloseTo(0.2, 5);
  });

  it("моргание роняет глаза к самым закрытым кадрам банка", () => {
    const z = desiredZ({ ...base, blink: 1 });
    // минимум eye-z в банке −0.98 (замер bank.json): цель чуть ниже его,
    // чтобы argmin гарантированно брал самые закрытые кадры
    expect(z[DIM.eye]).toBeLessThanOrEqual(-1.1);
  });
});

describe("pick", () => {
  it("находит кадр с нужным состоянием", () => {
    const b = bank();
    expect(pick(b, 0, [1, 0, 0, 0, 0, 0, 0, 0, 0])).toBe(1);
    expect(pick(b, 0, [0, 0, 0, 0, 0, 1, 0, 0, 0])).toBe(2);
    expect(pick(b, 0, [0, 0, 0, 0, 0, 0, 1, 0, 0])).toBe(3);
  });

  it("предпочитает текущий кадр при полном совпадении — без метания", () => {
    const b = bank();
    expect(pick(b, 0, [0, 0, 0, 0, 0, 0, 0, 0, 0])).toBe(0);
    // целевое состояние на 2 шага дальше в окне — идём туда
    expect(pick(b, 0, [0, 0, 0, 0, 0, 1, 0, 0, 0])).toBe(2);
  });

  it("резкая смена состояния находит кадр в окне", () => {
    const b = bank();
    expect(pick(b, 4, [0, 0, 0, 0, 0, 2, 0, 0, 0])).toBe(5);
    expect(pick(b, 1, [0, 0, 0, 0, 0, 2, 0, 0, 0])).toBe(5);
  });

  it("кадр за пределами окна выбирается, только если выигрыш велик", () => {
    const frames = Array.from({ length: 30 }, (_, i) => ({
      f: `f${i}.webp`, src: "m", i,
      v: i === 25 ? [0, 0, 0, 0, 0, 1, 0, 0, 0] : [0, 0, 0, 0, 0, 0, 0, 0, 0],
    }));
    const b = prepare({
      dims: ["open", "width", "lift", "asym", "eye", "brow", "yaw", "pitch", "roll"],
      size: [896, 1200],
      center: [0, 0, 0, 0, 0, 0, 0, 0, 0],
      scale: [1, 1, 1, 1, 1, 1, 1, 1, 1],
      frames,
    } satisfies Bank);
    // бровной кадр в 25 кадрах прочь: локально ничего нет — прыгаем
    expect(pick(b, 0, [0, 0, 0, 0, 0, 1, 0, 0, 0])).toBe(25);
    // почти одинаковый выигрыш (brow 0.4 против 0 в окне: 0.16 < margin 0.25)
    // не оправдывает прыжок — остаёмся в окне
    expect(pick(b, 0, [0, 0, 0, 0, 0, 0.4, 0, 0, 0])).toBe(0);
  });

  it("matchError: целевой кадр даёт нулевую ошибку", () => {
    const b = bank();
    expect(matchError(b, 2, frameZ(b, 2))).toBeCloseTo(0, 6);
    expect(matchError(b, 2, [1, 0, 0, 0, 0, 0, 0, 0, 0])).toBeGreaterThan(0.4);
  });
});
