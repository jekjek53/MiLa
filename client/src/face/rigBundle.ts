import rigMila from "../assets/mila/rig.json";
import milaAa from "../assets/mila/aa.jpg";
import milaBase from "../assets/mila/base.jpg";
import milaBlink from "../assets/mila/blink.jpg";
import milaEyes from "../assets/mila/eyes.jpg";
import milaMouth from "../assets/mila/mouth.jpg";
import milaTeeth from "../assets/mila/teeth.png";
import milaLut from "../assets/mila/lut.jpg";
import rigVera from "../assets/face/rig.json";
import aaVera from "../assets/face/aa.jpg";
import baseVera from "../assets/face/base.jpg";
import blinkVera from "../assets/face/blink.jpg";
import eyesVera from "../assets/face/eyes.jpg";
import mouthVera from "../assets/face/mouth.jpg";
import teethVera from "../assets/face/teeth.png";
import lutVera from "../assets/face/lut.jpg";

/**
 * Набор данных, из которых собирается лицо: сетка + фотографии + несколько
 * чисел, зависящих от кадра. Всё, что в риге специфично для конкретного лица,
 * живёт здесь, а не в FaceRig — иначе второй mesh-персонаж невозможен без
 * правки рендерера.
 */
export type Rig = {
  size: number[];
  count: number;
  pos: number[];
  crop: Record<string, number[]>;
  uvA: number[];
  uvK: number[];
  z: number[];
  wA: number[];
  wK: number[];
  wHead: number[];
  wBody: number[];
  iris: number[][];
  targets: Record<string, number[]>;
  skin: number[];
  eyes: number[];
  mouth: number[];
  /** Сетка 3x3 фотографий состояний губ; клетка s сэмплится по pos+targets[uvTargets[s]]. */
  lut?: { states: string[]; uvTargets: string[]; cell: number[]; box: number[]; grid: number[] };
};

export type RigBundle = {
  id: string;
  rig: Rig;
  /** Порядок обязанный: base, aa (открытый рот), blink, eyes, mouth, teeth, lut (опц.). */
  images: string[];
  /** Центр проекции поворота головы, в пикселях кадра. */
  pivot: [number, number];
  /** Небольшой overscan, чтобы поворот не открывал край кадра. */
  zoom: number;
  /** Граница между левым и правым глазом по x: по ней делим blink и радужки. */
  eyeSplit: number;
};

export const VERA: RigBundle = {
  id: "vera",
  rig: rigVera as unknown as Rig,
  images: [baseVera, aaVera, blinkVera, eyesVera, mouthVera, teethVera, lutVera],
  // пересобрано build_face_rig.py (коммит агента с Windows): pivot/eyeSplit
  // из вывода сборщика — не ручные константы старого build_rig.py
  pivot: [467, 1007],
  zoom: 1.035,
  eyeSplit: 477,
};

export const MILA: RigBundle = {
  id: "mila",
  rig: rigMila as unknown as Rig,
  images: [milaBase, milaAa, milaBlink, milaEyes, milaMouth, milaTeeth, milaLut],
  // центр поворота головы — шея под подбородком, eyeSplit — середина между глаз
  pivot: [457, 836],
  zoom: 1.05,
  eyeSplit: 459,
};

/** Персонаж без записи здесь рисуется патчами (RobotRig) — выбор в AgentFace. */
export const BUNDLES: Record<string, RigBundle> = { vera: VERA, mila: MILA };
