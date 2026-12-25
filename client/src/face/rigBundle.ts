import rigVera from "../assets/face/rig.json";
import aaVera from "../assets/face/aa.jpg";
import baseVera from "../assets/face/base.jpg";
import blinkVera from "../assets/face/blink.jpg";
import eyesVera from "../assets/face/eyes.jpg";
import mouthVera from "../assets/face/mouth.jpg";
import teethVera from "../assets/face/teeth.png";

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
};

export type RigBundle = {
  id: string;
  rig: Rig;
  /** Порядок обязанный: base, aa (открытый рот), blink, eyes, mouth, teeth. */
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
  images: [baseVera, aaVera, blinkVera, eyesVera, mouthVera, teethVera],
  pivot: [470, 830],
  zoom: 1.035,
  eyeSplit: 476,
};

export const BUNDLES: Record<string, RigBundle> = { vera: VERA };
