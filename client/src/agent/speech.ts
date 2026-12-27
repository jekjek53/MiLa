import { API_BASE, type TtsProvider } from "../settings";
import type { Mood, MouthShape } from "../face/expressions";

export type Segment = { text: string; mood?: Mood };
export type VoiceProfile = { rate: number; pitch: number };

type Frame = { at: number; char: number; shape: MouthShape };

const S = (open = 0, wide = 0, pucker = 0, press = 0, upperLip = 0): MouthShape => ({ open, wide, pucker, press, upperLip });

/** Русские буквы → форма рта */
const SHAPES: [string, MouthShape, number][] = [
  ["ая", S(0.72, 0.1), 105],
  ["эе", S(0.42, 0.4), 95],
  ["оё", S(0.46, 0, 0.62), 105],
  ["ую", S(0.2, 0, 1), 95],
  ["иый", S(0.2, 0.7, 0, 0, 0.35), 85],
  ["мбп", S(0, 0, 0, 1), 75],
  ["фв", S(0.1, 0.1, 0, 0, 0.7), 65],
  ["лнтдр", S(0.24, 0.15), 58],
  ["сзц", S(0.12, 0.45, 0, 0, 0.45), 72],
  ["шжчщ", S(0.18, 0, 0.5, 0, 0.5), 78],
  ["кгх", S(0.3, 0.05), 62],
  ["ъь", S(0.15, 0.2), 15],
];
const LATIN: Record<string, string> = { a: "а", e: "э", i: "и", y: "и", o: "о", u: "у", m: "м", b: "м", p: "м", f: "ф", v: "ф", w: "у", s: "с", z: "с" };
const REST = S();

function shapeOf(ch: string): [MouthShape, number] {
  const c = LATIN[ch] ?? ch;
  const hit = SHAPES.find(([set]) => set.includes(c));
  if (hit) return [hit[1], hit[2]];
  if (/[a-z]/.test(c)) return [S(0.24, 0.15), 60];
  if (/\d/.test(c)) return [S(0.45, 0.2), 260];
  if (/[.!?…]/.test(c)) return [REST, 260];
  if (/[,;:—–]/.test(c)) return [REST, 170];
  return [S(0.08), 38];
}

function timeline(text: string): { frames: Frame[]; total: number } {
  const frames: Frame[] = [];
  let at = 0;
  [...text.toLowerCase()].forEach((ch, char) => {
    const [shape, ms] = shapeOf(ch);
    frames.push({ at, char, shape });
    at += ms;
  });
  return { frames, total: at };
}

export function russianVoice(): SpeechSynthesisVoice | null {
  if (!("speechSynthesis" in window)) return null;
  const ru = speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith("ru"));
  const female = /svetlana|dariya|дарья|светлана|milena|милена|katya|катя|irina|ирина|tatyana|татьяна|google/i;
  return ru.find((v) => /natural|premium|enhanced/i.test(v.name) && female.test(v.name)) ?? ru.find((v) => female.test(v.name)) ?? ru[0] ?? null;
}

/** Сегменты в одну строку + смещение каждого сегмента в ней. */
function offsets(segments: Segment[]): { full: string; start: number[] } {
  const start: number[] = [];
  let full = "";
  for (const seg of segments) {
    if (full) full += " ";
    start.push(full.length);
    full += seg.text;
  }
  return { full, start };
}

export type SpeakHandlers = {
  onSegment: (index: number, segment: Segment) => void;
  onMouth: (shape: MouthShape | null) => void;
  onWord: (segment: number, char: number) => void;
};

/** Произносит фразы по очереди и отдаёт форму рта синхронно с голосом. */
export class Speaker {
  private run = 0;
  private pace = 1; // подстраивается под реальную скорость голоса
  private keep: SpeechSynthesisUtterance | null = null;
  private ext: HTMLAudioElement | null = null; // внешний TTS (Supertonic/Яндекс/…)
  private urls = new Map<string, string>(); // кэш синтезированных фраз
  private inflight = new Map<string, Promise<string>>(); // незавершённые запросы
  private spoken = { full: "", start: [] as number[], abs: 0 };

  stop() {
    this.run++;
    if (this.ext) {
      const audio = this.ext;
      this.ext = null;
      audio.pause();
      audio.removeAttribute("src");
    }
    if ("speechSynthesis" in window) speechSynthesis.cancel();
  }

  /**
   * Сколько текста агент произнёс к текущей секунде. presenter сверяет с этим
   * строку, пришедшую с микрофона: совпадение означает эхо из колонок, а не
   * реплику пользователя.
   */
  get spokenSoFar(): string {
    return this.spoken.full.slice(0, this.spoken.abs);
  }

  /** Отметка «до символа `char` сегмента `seg` досказали». */
  private mark(seg: number, char: number): void {
    const start = this.spoken.start[seg];
    if (start === undefined) return;
    this.spoken.abs = Math.max(this.spoken.abs, Math.min(start + char, this.spoken.full.length));
  }

  async speak(
    segments: Segment[],
    voiced: boolean,
    h: SpeakHandlers,
    voiceProfile: VoiceProfile = { rate: 1.02, pitch: 1.02 },
    ttsProvider: TtsProvider = "browser",
  ) {
    this.stop();
    const id = this.run;
    this.spoken = { ...offsets(segments), abs: 0 };
    // Префетч всех сегментов по порядку: Supertonic обрабатывает запросы
    // последовательно (~2.4 с), поэтому сегмент 0 обязан уйти первым — иначе
    // он ждёт в очереди за остальными и рот простаивает. Ошибки гасятся здесь,
    // в oneExternal тот же промис придёт из кэша.
    if (voiced && ttsProvider !== "browser") {
      void Promise.all(
        segments.map((s) => this.audioUrl(s.text, ttsProvider).catch(() => null)),
      );
    }
    for (let i = 0; i < segments.length; i++) {
      if (id !== this.run) return false;
      h.onSegment(i, segments[i]);
      const external = voiced && ttsProvider !== "browser";
      let ok = false;
      if (external) ok = await this.oneExternal(segments[i].text, ttsProvider, i, id, h);
      if (!ok) {
        if (id !== this.run) return false;
        await this.one(segments[i].text, i, id, voiced, h, voiceProfile);
      }
    }
    if (id !== this.run) return false;
    h.onMouth(null);
    return true;
  }

  /** Аудио с нашего бота (/api/tts); кэшируется по тексту, повторный запрос
   *  во время генерации ждёт тот же промис, а не дублирует его. */
  private async audioUrl(text: string, provider: TtsProvider): Promise<string> {
    const key = `${provider}\u0000${text}`;
    const cached = this.urls.get(key);
    if (cached) return cached;
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const job = (async () => {
      const res = await fetch(`${API_BASE}/api/tts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, provider }),
      });
      if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);
      const url = URL.createObjectURL(await res.blob());
      if (this.urls.size >= 80) {
        const oldest = this.urls.keys().next().value;
        if (oldest !== undefined) {
          URL.revokeObjectURL(this.urls.get(oldest)!);
          this.urls.delete(oldest);
        }
      }
      this.urls.set(key, url);
      return url;
    })();
    this.inflight.set(key, job);
    try {
      return await job;
    } finally {
      this.inflight.delete(key);
    }
  }

  /**
   * Проигрывает синтезированное аудио; рот двигается по таймлайну фразы,
   * растянутому к реальной длительности файла. false → вызывающий
   * переключается на браузерный speechSynthesis.
   */
  private oneExternal(
    text: string,
    provider: TtsProvider,
    seg: number,
    id: number,
    h: SpeakHandlers,
  ): Promise<boolean> {
    return this.audioUrl(text, provider).then(
      (url) =>
        new Promise<boolean>((resolve) => {
          if (id !== this.run) return resolve(false);
          const audio = new Audio(url);
          this.ext = audio;
          const { frames, total } = timeline(text);
          let done = false;
          let f = 0;
          let spoken = -1;
          const finish = (ok: boolean) => {
            if (done) return;
            done = true;
            clearTimeout(guard);
            if (this.ext === audio) this.ext = null;
            audio.removeAttribute("src");
            resolve(ok);
          };
          const guard = setTimeout(() => finish(false), 120_000);
          audio.onended = () => {
            h.onMouth(REST);
            finish(true);
          };
          audio.onerror = () => finish(false);
          const tick = () => {
            if (done) return;
            if (id !== this.run) return finish(false);
            const durationMs = (audio.duration || 0) * 1000;
            if (durationMs > 0 && total > 0) {
              const scale = durationMs / total;
              const pos = audio.currentTime * 1000;
              while (f < frames.length - 1 && frames[f + 1].at * scale <= pos + 45) f++;
              h.onMouth(pos >= durationMs ? REST : frames[f].shape);
              const c = frames[f]?.char ?? 0;
              if (c !== spoken) {
                if (c === 0 || (/\s/.test(text[c - 1] ?? "") && c > spoken)) {
                  this.mark(seg, c);
                  h.onWord(seg, c);
                }
                spoken = c;
              }
            }
            setTimeout(tick, 16);
          };
          audio.play().then(tick).catch(() => finish(false));
        }),
      () => Promise.resolve(false),
    );
  }

  private one(text: string, seg: number, id: number, voiced: boolean, h: SpeakHandlers, voiceProfile: VoiceProfile) {
    return new Promise<void>((resolve) => {
      const { frames, total } = timeline(text);
      const voice = voiced ? russianVoice() : null;
      let pos = 0;
      let last = performance.now();
      let started = false;
      let ended = false;
      let own = !voice; // речь без звука идёт по своим часам
      let startAt = 0;
      let f = 0;
      let spoken = -1;

      const tick = () => {
        if (id !== this.run) return resolve();
        const now = performance.now();
        const dt = now - last;
        last = now;
        if (started || own) pos += dt / this.pace;
        if (ended || (own && pos > total + 120)) {
          this.mark(seg, text.length);
          h.onWord(seg, text.length);
          h.onMouth(REST);
          return resolve();
        }
        while (f < frames.length - 1 && frames[f + 1].at <= pos + 45) f++;
        h.onMouth(started || own ? (pos > total ? REST : frames[f].shape) : REST);
        const c = frames[f]?.char ?? 0;
        if ((started || own) && c !== spoken) {
          if (c === 0 || (/\s/.test(text[c - 1] ?? "") && c > spoken)) {
            this.mark(seg, c);
            h.onWord(seg, c);
          }
          spoken = c;
        }
        setTimeout(tick, 16);
      };

      if (voice) {
        const u = new SpeechSynthesisUtterance(text);
        this.keep = u; // иначе Chrome может собрать объект до события end
        u.voice = voice;
        u.lang = voice.lang;
        u.rate = voiceProfile.rate;
        u.pitch = voiceProfile.pitch;
        u.onstart = () => {
          started = true;
          startAt = performance.now();
        };
        u.onboundary = (e) => {
          const target = frames[Math.min(e.charIndex, frames.length - 1)];
          if (!target) return;
          pos = target.at;
          f = e.charIndex;
        };
        u.onend = () => {
          if (own) return; // голос не запустился, фраза идёт без звука
          if (startAt && total > 600) this.pace = Math.min(1.7, Math.max(0.6, (performance.now() - startAt) / total));
          ended = true;
        };
        u.onerror = () => {
          own = true;
        };
        speechSynthesis.speak(u);
        setTimeout(() => {
          if (!started && !ended && id === this.run) {
            own = true;
            if (this.keep === u) speechSynthesis.cancel();
          }
        }, 1800);
      }
      tick();
    });
  }
}
