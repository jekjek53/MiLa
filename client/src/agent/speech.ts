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

/** Жесты, после которых браузер снова пускает звук (см. waitGesture). */
const GESTURES = ["pointerdown", "keydown"] as const;

/** Исход одной внешней фразы: звук пошёл, не пошёл из-за политики браузера, или ошибка. */
type ExtResult = "ok" | "fail" | "blocked";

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

/**
 * Фраза на очереди speechSynthesis. «Натуральные» голоса в Edge/Chromium
 * говорят длинную очередь сnetwork-паузами и обрывают её примерно на 15 с, а
 * за одно молчание между частями микрофон успевает поймать тишину. Режем по
 * границам предложений, до ~160 символов.
 */
export function chunkText(text: string, max = 160): { start: number; text: string }[] {
  const sentences = [...text.matchAll(/[^.!?…]+[.!?…]\s*|[^.!?…]+$/g)].map((m) => m[0]);
  const parts: { start: number; text: string }[] = [];
  let at = 0;
  for (const sent of sentences) {
    const start = text.indexOf(sent, at);
    at = start + sent.length;
    if (sent.length <= max) {
      parts.push({ start, text: sent });
      continue;
    }
    // внутри одного длинного предложения режем по запятым/пробелам
    let rest = sent;
    let shift = start;
    while (rest.length > max) {
      const cut = Math.max(
        rest.lastIndexOf(",", max),
        rest.lastIndexOf(" ", max),
        rest.lastIndexOf("-", max),
      );
      const k = cut > 40 ? cut + 1 : max;
      parts.push({ start: shift, text: rest.slice(0, k) });
      shift += k;
      rest = rest.slice(k);
    }
    if (rest.trim()) parts.push({ start: shift, text: rest });
  }
  return parts.filter((p) => p.text.trim());
}

export type SpeakHandlers = {
  onSegment: (index: number, segment: Segment) => void;
  onMouth: (shape: MouthShape | null) => void;
  onWord: (segment: number, char: number) => void;
  /** браузер не пустил звук без жеста: true — ждём нажатия, false — жест был, повтор пошёл */
  onBlocked?: (blocked: boolean) => void;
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
  private running = false;
  private endedAt = 0;

  /**
   * Эталон для фильтра эха: весь текст текущей реплики (или той, что кончилась
   * <5 с назад — хвост приходит в микрофон с запаздыванием). `spokenSoFar` для
   * этого не годится: это оценка по таймлайну, и на браузерных голосах без
   * boundary-событий она отстаёт от звука на несколько слов.
   */
  get echoText(): string {
    if (!this.spoken.full) return "";
    return this.running || performance.now() - this.endedAt < 5000 ? this.spoken.full : "";
  }

  stop() {
    this.run++;
    this.running = false;
    this.endedAt = performance.now();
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
    this.running = true;
    this.spoken = { ...offsets(segments), abs: 0 };
    // Префетч всех сегментов по порядку: Supertonic обрабатывает запросы
    // последовательно (~2.4 с), поэтому сегмент 0 обязан уйти первым — иначе
    // он ждёт в очереди за остальными и рот простаивает. Ошибки гасятся здесь,
    // в oneExternal тот же промис придёт из кэша.
    // Не больше двух одновременно: вспышка из пяти POST подряд на один
    // провайдер получает 429, а после неё фраза молча уходит браузерным
    // голосом — голос меняется посреди ответа.
    if (voiced && ttsProvider !== "browser") {
      void this.prefetchPool(segments.map((s) => s.text), ttsProvider, 2);
    }
    const finish = (ok: boolean) => {
      if (this.running && id === this.run) {
        this.running = false;
        this.endedAt = performance.now();
      }
      return ok;
    };
    for (let i = 0; i < segments.length; i++) {
      if (id !== this.run) return finish(false);
      h.onSegment(i, segments[i]);
      const external = voiced && ttsProvider !== "browser";
      let ok = false;
      if (external) {
        let r = await this.oneExternal(segments[i].text, ttsProvider, i, id, h);
        // Браузер не пустил звук без жеста. Раньше тут был тихий откат на
        // speechSynthesis: он молчал (нет голоса или нет жеста), а рот
        // двигался по таймеру — «говорит, но не слышно». Теперь ждём нажатия
        // и повторяем эту же фразу.
        while (r === "blocked") {
          if (id !== this.run) return finish(false);
          h.onBlocked?.(true);
          await this.waitGesture(id);
          if (id !== this.run) return finish(false);
          h.onBlocked?.(false);
          r = await this.oneExternal(segments[i].text, ttsProvider, i, id, h);
        }
        ok = r === "ok";
      }
      if (!ok) {
        if (id !== this.run) return finish(false);
        await this.one(segments[i].text, i, id, voiced, h, voiceProfile);
      }
    }
    if (id !== this.run) return finish(false);
    h.onMouth(null);
    return finish(true);
  }

  /** Очередь префетча: первый сегмент уходит сразу, остальные — в пределах
   *  `limit` одновременных запросов. */
  private async prefetchPool(texts: string[], provider: TtsProvider, limit: number): Promise<void> {
    const queue = [...texts];
    const worker = async (): Promise<void> => {
      for (;;) {
        const text = queue.shift();
        if (text === undefined) return;
        await this.audioUrl(text, provider).catch(() => null);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, limit) }, () => worker()));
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
      const blob = await res.blob();
      // пустой или обрезанный ответ — ошибка, а не «проигралось» в тишине
      if (blob.size < 64) throw new Error(`TTS: пустой ответ (${blob.size} байт)`);
      const url = URL.createObjectURL(blob);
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

  /** Ждёт жеста пользователя или смены реплики (stop) — что наступит раньше. */
  private waitGesture(id: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearInterval(poll);
        for (const t of GESTURES) window.removeEventListener(t, done, true);
        resolve();
      };
      const poll = setInterval(() => {
        if (id !== this.run) done();
      }, 200);
      for (const t of GESTURES) window.addEventListener(t, done, true);
    });
  }

  /**
   * Проигрывает синтезированное аудио; рот двигается по таймлайну фразы,
   * растянутому к реальной длительности файла. "blocked" — браузер запретил
   * звук без жеста (вызывающий ждёт нажатия и повторяет), "fail" — файла нет
   * или он не играется (тогда браузерный голос как запасной вариант).
   */
  private oneExternal(
    text: string,
    provider: TtsProvider,
    seg: number,
    id: number,
    h: SpeakHandlers,
  ): Promise<ExtResult> {
    return this.audioUrl(text, provider).then(
      (url) =>
        new Promise<ExtResult>((resolve) => {
          if (id !== this.run) return resolve("fail");
          const audio = new Audio(url);
          this.ext = audio;
          const { frames, total } = timeline(text);
          let done = false;
          let f = 0;
          let spoken = -1;
          const finish = (r: ExtResult) => {
            if (done) return;
            done = true;
            clearTimeout(guard);
            // элемент общий: отцепляем только свою фразу, чужую не трогаем
            if (this.ext === audio) {
              this.ext = null;
              audio.removeAttribute("src");
            }
            resolve(r);
          };
          const guard = setTimeout(() => finish("fail"), 120_000);
          audio.onended = () => {
            h.onMouth(REST);
            finish("ok");
          };
          audio.onerror = () => finish("fail");
          const tick = () => {
            if (done) return;
            if (id !== this.run) return finish("fail");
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
          audio.play().then(tick, (e: DOMException) =>
            finish(e?.name === "NotAllowedError" ? "blocked" : "fail"),
          );
        }),
      () => Promise.resolve<ExtResult>("fail"),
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
      let timers = 0;

      const done = () => {
        if (timers) {
          clearInterval(timers);
          timers = 0;
        }
        clearTimeout(watchdog);
        resolve();
      };

      const rearm = () => {
        // голос ещё не начался, но очередь занята: ждём дольше, не глушим фразу
        setTimeout(() => {
          if (id !== this.run || started || ended) return;
          if (!speechSynthesis.speaking && !speechSynthesis.pending) own = true;
        }, 6000);
      };

      const tick = () => {
        if (id !== this.run) return done();
        const now = performance.now();
        const dt = now - last;
        last = now;
        if (started || own) pos += dt / this.pace;
        if (ended || (own && pos > total + 120)) {
          this.mark(seg, text.length);
          h.onWord(seg, text.length);
          h.onMouth(REST);
          return done();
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

      // Watchdog: фразу могли не озвучить вовсе. Раньше было таймаутом на 1.8 с,
      // и на сетевых голосах Edge (старт дольше) это означало «молчим фразу»:
      // очередь снималась, пока голос ещё не начался. Теперь смотрим на
      // состояние speechSynthesis — пока `speaking` или `pending`, озвучка жива.
      const watchdog = setTimeout(() => {
        if (id !== this.run || started || ended) return;
        // раньше тут было 1800 мс вслепую: на сетевых голосах Edge старт очереди
        // занимает больше времени, и watchdog снимал фразу, которая ещё не
        // успела зазвучать — выглядело как «не дочитала».
        if (speechSynthesis.speaking || speechSynthesis.pending) rearm();
        else own = true;
      }, 2500);

      if (voice) {
        const parts = chunkText(text);
        let idx = 0;
        const speakPart = () => {
          if (id !== this.run || idx >= parts.length) return;
          const part = parts[idx];
          const u = new SpeechSynthesisUtterance(part.text);
          this.keep = u; // иначе Chrome может собрать объект до события end
          u.voice = voice;
          u.lang = voice.lang;
          u.rate = voiceProfile.rate;
          u.pitch = voiceProfile.pitch;
          u.onstart = () => {
            started = true;
            if (!startAt) startAt = performance.now();
          };
          u.onboundary = (e) => {
            const char = part.start + e.charIndex;
            const target = frames[Math.min(char, frames.length - 1)];
            if (!target) return;
            pos = target.at;
            f = char;
            // мост между таймлайном и реальным голосом: темп уточняется на каждом
            // событии, а не один раз в конце фразы — иначе рот едет вразнобой
            const elapsed = startAt ? performance.now() - startAt : 0;
            if (target.at > 300 && elapsed > 0) {
              const k = Math.min(2, Math.max(0.5, elapsed / target.at));
              this.pace = this.pace * 0.6 + k * 0.4;
            }
          };
          u.onend = () => {
            if (startAt && total > 600 && idx === parts.length - 1) {
              this.pace = Math.min(1.7, Math.max(0.6, (performance.now() - startAt) / total));
            }
            idx++;
            if (idx < parts.length) speakPart();
            else ended = true;
          };
          u.onerror = () => {
            own = true;
          };
          speechSynthesis.speak(u);
        };
        speakPart();
        // Chrome ставит очередь на паузу, если вкладка ушла в фон (а в Edgle их
        // AI-панель уводит). Без resume фраза «не дочитывается» до конца.
        timers = window.setInterval(() => {
          if (id !== this.run) return;
          if (speechSynthesis.paused) speechSynthesis.resume();
          // очередь могла молча опустеть, так и не начав звучать: пробуем
          // ещё раз, иначе фраза прошла бы молча («не дочитывает»)
          if (!started && !ended && !own && this.keep
              && !speechSynthesis.speaking && !speechSynthesis.pending) {
            speechSynthesis.speak(this.keep);
          }
        }, 3000);
      }
      tick();
    });
  }
}
