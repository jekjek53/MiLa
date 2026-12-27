// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Постоянная сессия распознавания на каждом onresult отдаёт весь список
 * результатов с начала. Если commit сбрасывать seenResults в 0, уже
 * отправленная фраза накапливается вторично и через тишину уходит новым
 * ходом — агент отвечает на собственный повторённый вопрос в петлю.
 */

type Result = { isFinal: boolean; 0: { transcript: string } };

class FakeRec {
  static last: FakeRec | null = null;
  lang = "";
  interimResults = false;
  continuous = false;
  onresult: ((e: { results: Result[] }) => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  started = 0;
  aborted = 0;
  constructor() {
    FakeRec.last = this;
  }
  start() {
    this.started++;
  }
  stop() {}
  abort() {
    this.aborted++;
  }
  emit(results: Result[]) {
    this.onresult?.({ results });
  }
}

const rec = (t: string, isFinal: boolean): Result => ({ isFinal, 0: { transcript: t } });

describe("listenAlways — повторная доставка результатов не даёт второго хода", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeRec.last = null;
    (globalThis as Record<string, unknown>).window = globalThis;
    (globalThis as Record<string, unknown>).SpeechRecognition = FakeRec;
    vi.resetModules();
  });
  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as Record<string, unknown>).SpeechRecognition;
  });

  const boot = async () => {
    const utterances: string[] = [];
    const mod = await import("./listen");
    const mic = mod.listenAlways({
      onInterim: () => {},
      onUtterance: (t) => utterances.push(t),
      onError: () => {},
    });
    mic?.resume();
    const r = FakeRec.last!;
    return { utterances, r, mic };
  };

  it("фраза уходит один раз, даже если сессия повторно отдаёт тот же список", async () => {
    const { utterances, r } = await boot();
    r.emit([rec("столица франции", false)]);
    vi.advanceTimersByTime(1400); // тишина → commit
    expect(utterances).toEqual(["столица франции"]);

    // тот же список приходит снова (стандартное поведение continuous-сессии)
    r.emit([rec("столица франции", false)]);
    vi.advanceTimersByTime(5000);
    expect(utterances).toEqual(["столица франции"]); // петли нет

    // и ещё раз, уже с финализацией
    r.emit([rec("столица франции", true)]);
    vi.advanceTimersByTime(5000);
    expect(utterances).toEqual(["столица франции"]);
  });

  it("новая реплика в той же сессии обрабатывается", async () => {
    const { utterances, r } = await boot();
    r.emit([rec("первый вопрос", false)]);
    vi.advanceTimersByTime(1400);
    r.emit([rec("первый вопрос", true), rec("второй вопрос", false)]);
    vi.advanceTimersByTime(1400);
    expect(utterances).toEqual(["первый вопрос", "второй вопрос"]);
  });

  it("после onend и перезапуска сессии счётчик начинается заново", async () => {
    const { utterances, r } = await boot();
    r.emit([rec("до обрыва", false)]);
    vi.advanceTimersByTime(1400);
    r.onend?.();
    vi.advanceTimersByTime(300); // рестарт через 150 мс
    expect(r.started).toBeGreaterThan(1);
    r.emit([rec("новая сессия", false)]);
    vi.advanceTimersByTime(1400);
    expect(utterances).toEqual(["до обрыва", "новая сессия"]);
  });
});
