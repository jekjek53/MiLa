/** Каналы мимики — те же имена, что у форм в rig.json. Значения 0…1. */
export type Channel =
  | "open"
  | "wide"
  | "pucker"
  | "press"
  | "upperLip"
  | "smile"
  | "frown"
  | "browUp"
  | "browInner"
  | "browDown"
  | "squint"
  | "lidUp"
  /** асимметричная улыбка (кадр smirk); нет цели в риге — канал игнорируется */
  | "smirk";

export type MouthShape = Record<"open" | "wide" | "pucker" | "press" | "upperLip", number>;

export type Pose = { yaw: number; pitch: number; roll: number; gazeX: number; gazeY: number };

export type Mood = "calm" | "smile" | "surprise" | "concern" | "think" | "serious" | "listen" | "read";

const pose = (p: Partial<Pose> = {}): Pose => ({ yaw: 0, pitch: 0, roll: 0, gazeX: 0, gazeY: 0, ...p });

/** Новая эмоция = новая строка в этой таблице. */
export const MOODS: Record<Mood, { channels: Partial<Record<Channel, number>>; pose: Pose }> = {
  calm: { channels: { smile: 0.12 }, pose: pose({ yaw: -0.022, pitch: 0.012, roll: 0.008 }) },
  // smirk — теперь настоящая фотография (кадр smirk.png у обоих): асимметрия
  // обязательна, идеально симметричная улыбка и есть «кукла»
  smile: { channels: { smile: 1, squint: 0.8, browUp: 0.12, smirk: 0.3 }, pose: pose({ yaw: 0.035, roll: 0.038, pitch: -0.022 }) },
  surprise: { channels: { browUp: 1, lidUp: 0.8, open: 0.2, pucker: 0.2 }, pose: pose({ yaw: 0.03, pitch: -0.085, roll: 0.012 }) },
  concern: { channels: { browInner: 1, frown: 0.7, squint: 0.2 }, pose: pose({ yaw: -0.05, roll: -0.05, pitch: 0.05 }) },
  think: {
    channels: { browInner: 0.3, browUp: 0.35, press: 0.35, frown: 0.15 },
    pose: pose({ yaw: 0.19, pitch: -0.05, roll: 0.075, gazeX: 11, gazeY: -3.5 }),
  },
  serious: { channels: { browDown: 0.9, squint: 0.35, press: 0.2 }, pose: pose({ yaw: -0.035, pitch: 0.062, roll: -0.012 }) },
  listen: { channels: { browUp: 0.32, smile: 0.3, lidUp: 0.25 }, pose: pose({ yaw: -0.1, roll: 0.052, pitch: 0.022, gazeX: -3 }) },
  read: { channels: { smile: 0.18 }, pose: pose({ yaw: 0.075, pitch: 0.055, gazeX: 10, gazeY: 4 }) },
};
