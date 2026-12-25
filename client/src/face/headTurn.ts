import type { Pose } from "./expressions";

/**
 * Поворот головы как настоящая перспективная ротация 2.5D-сетки.
 *
 * Раньше в FaceRig смещение считалось так:
 *
 *     dx = p.yaw * (Z_REF - z + 60)
 *
 * То есть зависело ТОЛЬКО от глубины вершины. Параллакс по направлению был
 * верный (ближнее двигается сильнее), но силуэт не менялся: дальняя щека не
 * сжималась к центру, ближняя не расходилась. Глаз читает это как сдвиг
 * фотографии, а не как поворот головы.
 *
 * Здесь — корректная композиция roll → yaw → pitch с перспективным делением:
 * точка (x, d) вокруг вертикальной оси, затем вокруг горизонтальной, затем
 * x' = x·f/(f − z). За счёт члена x·cos(yaw) появляется укорочение
 * дальнего края, и голова начинает «ехать» в поворот, а не вбок.
 *
 * Система координат повторяет rig.json: там z РАСТЁТ к заднему плану
 * (кончик лица z = −116, уши/фон z = +50), поэтому глубиной к камере
 * считается d = −z.
 */

/** Дистанция камеры в пикселях сетки (сетка 896×1200). Меньше — «рыбий глаз». */
export const HEAD_FOCAL = 1100;

export type HeadRotation = {
  cy: number;
  sy: number;
  cp: number;
  sp: number;
  cr: number;
  sr: number;
  focal: number;
};

/** Считаем тригонометрию один раз на кадр, а не на каждую из ~1500 вершин. */
export function makeHeadRot(pose: Pick<Pose, "yaw" | "pitch" | "roll">, focal = HEAD_FOCAL): HeadRotation {
  return {
    cy: Math.cos(pose.yaw),
    sy: Math.sin(pose.yaw),
    cp: Math.cos(pose.pitch),
    sp: Math.sin(pose.pitch),
    cr: Math.cos(pose.roll),
    sr: Math.sin(pose.roll),
    focal,
  };
}

/**
 * Смещение вершины относительно её покоя. Пишется в out[0], out[1], чтобы
 * не плодить объекты в кадровом цикле.
 *
 * @param px координата относительно оси вращения (x − pivotX)
 * @param py координата относительно оси вращения (y − pivotY)
 * @param z  глубина из rig.json (растёт от камеры)
 */
export function applyHeadRot(rot: HeadRotation, px: number, py: number, z: number, out: Float32Array, offset = 0): void {
  const d = -z;

  // крен вокруг оси камеры
  const x0 = px * rot.cr - py * rot.sr;
  const y0 = px * rot.sr + py * rot.cr;

  // рыскание: нос уходит в сторону, дальняя щека едет к центру
  const x1 = x0 * rot.cy + d * rot.sy;
  const z1 = -x0 * rot.sy + d * rot.cy;

  // тангаж
  const y2 = y0 * rot.cp - z1 * rot.sp;
  const z2 = y0 * rot.sp + z1 * rot.cp;

  // перспектива: ближее крупнее. Нормировка на s0 обязательна: сетка уже
  // спроецирована с фотографии, поэтому без неё и при yaw = 0 оставался бы
  // статический сдвиг до ~23 px по краям лица (при f=1600, px=300, d=116).
  const s = rot.focal / (rot.focal - z2);
  const s0 = rot.focal / (rot.focal - d);

  out[offset] = x1 * s - px * s0;
  out[offset + 1] = y2 * s - py * s0;
}
