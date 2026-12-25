import veraPortrait from "./assets/face/base.jpg";
import milaPortrait from "./assets/robot/base.webp";

export type CharacterId = "vera" | "mila";

export type Character = {
  id: CharacterId;
  name: string;
  subtitle: string;
  portrait: string;
  greeting: string;
  voice: { rate: number; pitch: number };
};

export const CHARACTERS: Record<CharacterId, Character> = {
  vera: {
    id: "vera",
    name: "Вера",
    subtitle: "Тёплый собеседник",
    portrait: veraPortrait,
    greeting: "Здравствуйте! Я Вера. Нажмите на микрофон и говорите или напишите мне.",
    voice: { rate: 1.02, pitch: 1.02 },
  },
  mila: {
    id: "mila",
    name: "Мила",
    subtitle: "Андроид в мастерской",
    portrait: milaPortrait,
    greeting: "Здравствуйте! Я Мила. Можете написать мне или поговорить со мной голосом.",
    voice: { rate: .98, pitch: .94 },
  },
};

export const CHARACTER_ORDER: CharacterId[] = ["vera", "mila"];
export const STORAGE_KEY = "mila-character-v1";
const LEGACY_STORAGE_KEY = "vera-agent-character-v1";

export function savedCharacter(): CharacterId {
  try {
    const stored = localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(LEGACY_STORAGE_KEY);
    return stored === "vera" ? "vera" : "mila";
  } catch {
    return "mila";
  }
}
