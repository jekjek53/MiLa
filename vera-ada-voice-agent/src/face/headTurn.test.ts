import { describe, expect, it } from "vitest";
import { applyHeadRot, HEAD_FOCAL, makeHeadRot } from "./headTurn";

/**
 * Смоук-тест геометрии поворота головы.
 *
 * Это тот уровень, где регрессии дорого стоят: ошибка в формуле не роняет
 * приложение, она просто делает движение незаметным (что и было в проекте —
 * think давал 1.4° реального угла) либо добавляет статическую деформацию
 * лица при неподвижной позе.
 *
 * Числа соответствуют HEAD_FOCAL = 1100; при смене фокуса таблицу
 * переснять, а не подгонять допуски.
 */

const dv = new Float32Array(2);

function dx(pose: { yaw: number; pitch?: number; roll?: number }, x: number, z: number): number {
  const rot = makeHeadRot({ yaw: pose.yaw, pitch: pose.pitch ?? 0, roll: pose.roll ?? 0 }, HEAD_FOCAL);
  applyHeadRot(rot, x, 0, z, dv);
  return dv[0];
}

/**
 * Строка из FaceRig.ts до правки: dx = p.yaw * (Z_REF - z + 60).
 * Аргумент x принимаем и игнорируем ровно так, как игнорировала оригинальная
 * формула, — в этом и суть дефекта.
 */
function legacyDx(_x: number, z: number, yaw: number): number {
  return yaw * (40 - z + 60);
}

describe("headTurn — покоя нет деформации", () => {
  it("при yaw = pitch = roll = 0 смещение точно нулевое", () => {
    // Нормировка на масштаб покоя (s0) обязательна: сетка уже спроецирована
    // с фотографии. Без неё на x=377, z=-116 оставалось ~23 px сдвига.
    for (const [x, z] of [[0, 0], [377, -116], [-300, 50], [300, -20], [800, 0]] as const) {
      const rot = makeHeadRot({ yaw: 0, pitch: 0, roll: 0 }, HEAD_FOCAL);
      applyHeadRot(rot, x, -330, z, dv);
      expect(dv[0], `dx для x=${x} z=${z}`).toBeCloseTo(0, 9);
      expect(dv[1], `dy для x=${x} z=${z}`).toBeCloseTo(0, 9);
    }
  });

  it("нос (ближняя точка) в покое не уезжает", () => {
    expect(dx({ yaw: 0 }, 0, -116)).toBe(0);
  });
});

describe("headTurn — это поворот, а не сдвиг картинки", () => {
  it("ближние к камере точки движутся сильнее дальних", () => {
    const yaw = 0.19;
    const nose = dx({ yaw }, 0, -116); // z минимальный = ближе всех
    const center = dx({ yaw }, 0, 0);
    const ear = dx({ yaw }, 0, 50); // дальняя плоскость
    expect(nose).toBeGreaterThan(15);
    expect(nose).toBeGreaterThan(center);
    expect(center).toBeGreaterThan(ear);
  });

  it("противоположные края лица движутся по-разному: один сжимается, другой расходится", () => {
    // Ключевое отличие от старой формулы: там dx был одинаков при x=±300,
    // то есть лицо уезжало вбок целиком, без укорочения силуэта.
    const yaw = 0.19;
    const left = dx({ yaw }, -300, 0);
    const right = dx({ yaw }, 300, 0);
    expect(Math.abs(left - right), "края должны расходиться").toBeGreaterThan(6);

    const leftAbs = Math.abs(-300 + left);
    const rightAbs = Math.abs(300 + right);
    expect(rightAbs, "дальний край сжимается к центру").toBeLessThan(300);
    expect(leftAbs, "ближний край выходит наружу").toBeGreaterThan(300);
  });

  it("старая формула давала чистый перенос — тест ловит именно это", () => {
    const yaw = 0.19;
    // У старой: оба края при одной глубине двигались одинаково => силуэт не менялся
    expect(legacyDx(-300, 0, yaw)).toBeCloseTo(legacyDx(300, 0, yaw), 9);
    // У новой: разные => есть укорочение дальнего края
    expect(Math.abs(dx({ yaw }, -300, 0) - dx({ yaw }, 300, 0))).toBeGreaterThan(6);
  });

  it("амплитуда: think даёт заметный угол, а не 1.4°", () => {
    // MOODS.think.yaw = 0.19 рад; на прежнем коде это было 0.045 рад (2.6°)
    // и на малом множителе — на глаз неподвижно.
    const nose = dx({ yaw: 0.19 }, 0, -116);
    expect(nose).toBeGreaterThan(20);
    expect(dx({ yaw: 0.3 }, 0, -116)).toBeGreaterThan(nose);
  });
});

describe("headTurn — устойчивость", () => {
  it("на средней линии знак меняется вместе со знаком yaw", () => {
    // Только x = 0 симметрично: там x1 = d·sin(yaw), а масштаб s зависит от
    // cos(yaw), то есть от знака не зависит.
    for (const z of [-116, -60, 0, 50]) {
      expect(dx({ yaw: 0.19 }, 0, z)).toBeCloseTo(-dx({ yaw: -0.19 }, 0, z), 6);
    }
  });

  it("вне средней линии антидисимметрии нет — это признак перспективы, а не сдвига", () => {
    // Для x ≠ 0 глубина точки зависит от знака yaw: z2 = -x·sin(yaw) + d·cos(yaw),
    // значит и масштаб s разный. Если бы это равенство вдруг стало верным для
    // x ≠ 0, из формулы пропала бы перспектива (вернулся бы прежний перенос).
    const off = (x: number) => Math.abs(dx({ yaw: 0.19 }, x, -116) + dx({ yaw: -0.19 }, x, -116));
    expect(off(0)).toBeLessThan(1e-6);
    expect(off(-300)).toBeGreaterThan(1);
    expect(off(300)).toBeGreaterThan(1);
  });

  it("нет NaN и деления на ноль вплоть до 60°", () => {
    for (let yaw = -1.05; yaw <= 1.05; yaw += 0.05) {
      for (const z of [-116, -60, 0, 50]) {
        for (const x of [-450, 0, 450]) {
          const rot = makeHeadRot({ yaw, pitch: 0.3, roll: 0.2 }, HEAD_FOCAL);
          applyHeadRot(rot, x, -330, z, dv);
          expect(Number.isFinite(dv[0]), `dx x=${x} z=${z} yaw=${yaw.toFixed(2)}`).toBe(true);
          expect(Number.isFinite(dv[1]), `dy x=${x} z=${z} yaw=${yaw.toFixed(2)}`).toBe(true);
        }
      }
    }
  });

  it("фокус больше — перспектива слабее (защита от случайного 300)", () => {
    const weak = makeHeadRot({ yaw: 0.19, pitch: 0, roll: 0 }, 4000);
    const strong = makeHeadRot({ yaw: 0.19, pitch: 0, roll: 0 }, 400);
    const a = new Float32Array(2);
    const b = new Float32Array(2);
    applyHeadRot(weak, 0, 0, -116, a);
    applyHeadRot(strong, 0, 0, -116, b);
    expect(Math.abs(b[0])).toBeGreaterThan(Math.abs(a[0]));
  });
});
