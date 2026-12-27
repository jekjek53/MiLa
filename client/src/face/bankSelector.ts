import { MOODS, type Channel, type MouthShape, type Mood } from "./expressions";

/**
 * Банк живых кадров: каждый кадр — реальный кадр эталонного видео с
 * посчитанными метриками состояния (см. tools/bank_build.py). Выбор кадра
 * вместо деформации одной фотографии — то, что даёт настоящий объём при
 * повороте: ракурс меняется, а не репроектится.
 *
 * Всё здесь — чистые функции без DOM: поведение выбора тестируется строками
 * (bankSelector.test.ts), а не скриншотами.
 */

export type BankFrame = { f: string; src: string; i: number; v: number[] };

export type Bank = {
  dims: string[];
  size: [number, number];
  /** Медиана и p05..p95 по кандидатам — шкала, в которой живёт z-пространство. */
  center: number[];
  scale: number[];
  frames: BankFrame[];
};

/** Индексы осей в v[] — тот же порядок, что DIMS в bank_build.py. */
export const DIM = {
  open: 0, width: 1, lift: 2, asym: 3,
  eye: 4, brow: 5, yaw: 6, pitch: 7, roll: 8,
} as const;

/** Подготовленный банк: z-оценки всех кадров один раз, чтобы не считать в кадре. */
export type PreparedBank = Bank & { zs: Float32Array };

export function prepare(bank: Bank): PreparedBank {
  const n = bank.frames.length;
  const d = bank.dims.length;
  const zs = new Float32Array(n * d);
  for (let i = 0; i < n; i++) {
    const v = bank.frames[i].v;
    for (let j = 0; j < d; j++) {
      zs[i * d + j] = (v[j] - bank.center[j]) / (bank.scale[j] || 1);
    }
  }
  return { ...bank, zs };
}

/**
 * Пределы позы MOODS в радианах: «максимум таблицы поз = край референса».
 * Константы не выдуманы — это максимумы |pose.*| по всем мудам (calm..read),
 * единица z там = p05..p95 измеренных видео.
 */
const YAW_MAX = 0.19;
const PITCH_MAX = 0.085;
const ROLL_MAX = 0.075;

export type DesiredInput = {
  mood: Mood;
  mouth: MouthShape | null;
  /** сглаженная поза головы, радианы (как у FaceRig.pose) */
  pose: { yaw: number; pitch: number; roll: number };
  /** моргание 0..1 (1 — глаза закрыты) */
  blink: number;
  /** микрокивок слушания, в единицах z-pitch */
  nod: number;
  /** ударное слово: подъём бровей, в единицах z-brow */
  lift: number;
  /** случайный дрейф по осям, единицы z */
  drift: [number, number, number];
};

const clamp = (v: number, a = -3, b = 3) => Math.min(b, Math.max(a, v));

/**
 * Желаемое состояние в z-пространстве банка.
 *
 * Правило нормировки: 1 z = весь устойчивый диапазон референса (p05..p95),
 * 0 = медиана. Канал мимики 0..1 размаплен на -1..+1 по физическому смыслу
 * (browUp поднимает брови к p95, browDown опускает к p05 и т.д.), а поза из
 * MOODS делится на свой максимум по таблице. Никаких «на глаз» амплитуд.
 */
export function desiredZ(inp: DesiredInput): number[] {
  const ch: Partial<Record<Channel, number>> = MOODS[inp.mood].channels;
  const open = ch.open ?? 0;
  const wide = ch.wide ?? 0;
  const pucker = ch.pucker ?? 0;
  const press = ch.press ?? 0;
  const smile = ch.smile ?? 0;
  const frown = ch.frown ?? 0;
  const browUp = ch.browUp ?? 0;
  const browInner = ch.browInner ?? 0;
  const browDown = ch.browDown ?? 0;
  const squint = ch.squint ?? 0;
  const lidUp = ch.lidUp ?? 0;
  const smirk = ch.smirk ?? 0;
  const talk = inp.mouth;

  const zOpen = talk ? talk.open : open;
  const zWidth = (talk ? talk.wide : wide) - (talk ? talk.pucker : pucker)
    + smile * 0.45 - (talk ? talk.press : press) * 0.4;
  const zLift = smile * (talk ? 0.62 : 1) - frown * 0.8;
  const zAsym = smirk;
  const zEye = 0.9 * lidUp - 0.9 * squint - inp.blink * 1.15;
  const zBrow = browUp + 0.45 * browInner - browDown + inp.lift;
  const zYaw = inp.pose.yaw / YAW_MAX + inp.drift[0];
  const zPitch = (inp.pose.pitch) / PITCH_MAX + inp.nod + inp.drift[1];
  const zRoll = inp.pose.roll / ROLL_MAX + inp.drift[2];
  return [
    clamp(zOpen - (talk ? talk.press : press) * 0.5 - pucker * 0.3),
    clamp(zWidth),
    clamp(zLift),
    clamp(zAsym),
    clamp(zEye),
    clamp(zBrow),
    clamp(zYaw),
    clamp(zPitch),
    clamp(zRoll),
  ];
}

/**
 * Выбор кадра, две фазы:
 *
 *  1. Лучший в окне ±W вокруг текущего кадра (и внутри того же видео —
 *     склейка двух роликов посреди движения даёт видимый рывок). Окно даёт
 *     шаг по шкале времени: движение остаётся живым, кадры идут из видео.
 *  2. Лучший во всём банке. Если он заметно лучше локального (разница
 *     больше margin в сумме квадратов), перепрыгиваем: иначе смена фазы,
 *     визема или моргание не находят своих кадров — они редко лежат в ±10.
 *
 * Порог margin отделяет «фаза не нашла позу» (разброс ~1–3) от шума
 * покоя (соседние кадры различаются <0.1): без него риг метался бы между
 * двумя почти одинаково подходящими кадрами.
 */
export function pick(
  bank: PreparedBank,
  cur: number,
  desired: number[],
  window = 10,
  margin = 0.25,
  weights?: number[],
): number {
  const n = bank.frames.length;
  if (!n) return 0;
  const d = bank.dims.length;
  const zs = bank.zs;
  const score = (i: number) => {
    let s = 0;
    const o = i * d;
    for (let j = 0; j < d; j++) {
      const dz = zs[o + j] - desired[j];
      s += dz * dz * (weights?.[j] ?? 1);
    }
    return s;
  };
  const src = bank.frames[cur]?.src;
  let local = cur;
  let localScore = score(cur);
  const from = Math.max(0, cur - window);
  const to = Math.min(n - 1, cur + window);
  for (let i = from; i <= to; i++) {
    if (bank.frames[i].src !== src) continue;
    const s = score(i);
    if (s < localScore) {
      localScore = s;
      local = i;
    }
  }
  let global = 0;
  let globalScore = score(0);
  for (let i = 1; i < n; i++) {
    const s = score(i);
    if (s < globalScore) {
      globalScore = s;
      global = i;
    }
  }
  return globalScore < localScore - margin ? global : local;
}

/** z-оценка кадра (для тестов и смоука: показать, куда «смотрит» риг). */
export function frameZ(bank: PreparedBank, i: number): number[] {
  const d = bank.dims.length;
  return Array.from(bank.zs.slice(i * d, i * d + d));
}

/** Среднеквадратичное расстояние desired ↔ z кадра, без учёта окна. */
export function matchError(bank: PreparedBank, i: number, desired: number[]): number {
  const z = frameZ(bank, i);
  let s = 0;
  for (let j = 0; j < z.length; j++) s += (z[j] - desired[j]) ** 2;
  return Math.sqrt(s / z.length);
}
