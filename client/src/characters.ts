import milaPortrait from "./assets/robot/base.webp";

export type CharacterId = "mila";

export type Character = {
  id: CharacterId;
  name: string;
  subtitle: string;
  portrait: string;
  greeting: string;
  voice: { rate: number; pitch: number };
};

export const CHARACTERS: Record<CharacterId, Character> = {
  mila: {
    id: "mila",
    name: "Мила",
    subtitle: "Андроид в мастерской",
    portrait: milaPortrait,
    greeting: "Здравствуйте! Я Мила. Можете написать мне или поговорить со мной голосом.",
    voice: { rate: .98, pitch: .94 },
  },
};
