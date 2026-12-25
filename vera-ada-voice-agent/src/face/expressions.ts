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
  | "lidUp";

export type MouthShape = Record<"open" | "wide" | "pucker" | "press" | "upperLip", number>;

export type Pose = { yaw: number; pitch: number; roll: number; gazeX: number; gazeY: number };

export type Mood = "calm" | "smile" | "surprise" | "concern" | "think" | "serious" | "listen" | "read";

const pose = (p: Partial<Pose> = {}): Pose => ({ yaw: 0, pitch: 0, roll: 0, gazeX: 0, gazeY: 0, ...p });

/** Новая эмоция = новая строка в этой таблице. */
export const MOODS: Record<Mood, { channels: Partial<Record<Channel, number>>; pose: Pose }> = {
  calm: { channels: { smile: 0.12 }, pose: pose() },
  smile: { channels: { smile: 1, squint: 0.8, browUp: 0.12 }, pose: pose({ roll: 0.012, pitch: -0.01 }) },
  surprise: { channels: { browUp: 1, lidUp: 0.8, open: 0.2, pucker: 0.2 }, pose: pose({ pitch: -0.035 }) },
  concern: { channels: { browInner: 1, frown: 0.7, squint: 0.2 }, pose: pose({ roll: -0.022, pitch: 0.025 }) },
  think: {
    channels: { browInner: 0.3, browUp: 0.35, press: 0.35, frown: 0.15 },
    pose: pose({ yaw: 0.045, pitch: -0.03, roll: 0.018, gazeX: 8, gazeY: -2.5 }),
  },
  serious: { channels: { browDown: 0.9, squint: 0.35, press: 0.2 }, pose: pose({ pitch: 0.03 }) },
  listen: { channels: { browUp: 0.32, smile: 0.3, lidUp: 0.25 }, pose: pose({ roll: 0.024, pitch: 0.015 }) },
  read: { channels: { smile: 0.18 }, pose: pose({ yaw: 0.03, pitch: 0.012, gazeX: 8, gazeY: 2 }) },
};
