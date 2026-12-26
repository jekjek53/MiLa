import type { Mood, MouthShape } from "./expressions";

/** Shared controls for characters rendered by different animation engines. */
export interface FaceController {
  start(): Promise<void>;
  dispose(): void;
  setMood(mood: Mood): void;
  setMouth(shape: MouthShape | null): void;
  accent(power?: number): void;
  /** Собеседник говорит: риг может отреагировать кивком/мимикой слушания. */
  userActivity?(): void;
}
