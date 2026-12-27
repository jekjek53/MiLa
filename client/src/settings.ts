/** Настройки голоса: что озвучивать и насколько подробно отвечать. */

export type TtsProvider = "yandex" | "elevenlabs" | "supertonic" | "browser";
export type Verbosity = "short" | "detailed";
export type VoiceSettings = {
  ttsProvider: TtsProvider;
  verbosity: Verbosity;
  /** Перебивание голосом: на время ответа агента микрофон не глушится.
   *  По умолчанию выключено — включается в настройках, см. `DEFAULTS`. */
  bargeIn: boolean;
};

/** HTTP-API нашего бота (server/webapi.py): /api/chat и /api/tts. */
export const API_BASE: string =
  (import.meta.env.VITE_API_BASE as string | undefined) ?? "http://localhost:7860";

export const TTS_PROVIDERS: { id: TtsProvider; label: string }[] = [
  { id: "yandex", label: "Яндекс · Алёна" },
  { id: "elevenlabs", label: "ElevenLabs · lily" },
  { id: "supertonic", label: "Supertonic · F2 (офлайн)" },
  { id: "browser", label: "Браузерный" },
];

const KEY = "mila-voice-v1";
// Ключ времён, когда проект назывался по имени одного персонажа. Читаем его как
// fallback, чтобы настройки не сбросились из-за переименования; запись всегда
// идёт в новый.
const LEGACY_KEY = "vera-agent-voice-v1";
const DEFAULTS: VoiceSettings = { ttsProvider: "supertonic", verbosity: "short", bargeIn: false };

export function loadSettings(): VoiceSettings {
  try {
    const stored = localStorage.getItem(KEY) ?? localStorage.getItem(LEGACY_KEY) ?? "";
    const raw = JSON.parse(stored) as Partial<VoiceSettings>;
    return {
      ttsProvider: TTS_PROVIDERS.some((p) => p.id === raw.ttsProvider) ? (raw.ttsProvider as TtsProvider) : DEFAULTS.ttsProvider,
      verbosity: raw.verbosity === "short" || raw.verbosity === "detailed" ? raw.verbosity : DEFAULTS.verbosity,
      // Перебивание — по включению, а не по умолчанию: пока фильтр эха не
      // проверен на реальном железе, постоянный микрофон во время озвучки
      // оборачивается тем, что агент перебивает сам себя (Edge/Edgle,
      // «натуральные» голоса без boundary-событий). См. AGENTS.md §2.
      bargeIn: raw.bargeIn === true,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(settings: VoiceSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    /* private mode may block storage */
  }
}
