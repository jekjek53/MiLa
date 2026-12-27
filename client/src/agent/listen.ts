type RecResult = { isFinal: boolean; 0: { transcript: string } };
type Rec = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { results: ArrayLike<RecResult> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};
type RecCtor = new () => Rec;

const w = window as unknown as { SpeechRecognition?: RecCtor; webkitSpeechRecognition?: RecCtor };
const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;

const ERRORS: Record<string, string> = {
  "not-allowed": "Браузер не даёт слушать без клика. Нажмите на кнопку микрофона ещё раз.",
  "service-not-allowed": "Распознавание речи здесь недоступно. Напишите сообщение текстом.",
  "audio-capture": "Микрофон не найден. Напишите сообщение текстом.",
  network: "Сервис распознавания речи не отвечает. Напишите сообщение текстом.",
};

export type AlwaysMic = {
  /** Приостановить слушание (например, пока агент говорит). */
  pause(): void;
  /** Слушать снова; вызывается после клика пользователя, если браузер требует жест. */
  resume(): void;
  /**
   * Забыто: фраза уже обработана (например, ею перебили озвучку), повторять её
   * как обычный ход не нужно. Сбрасывает незакрытую реплику и помечает
   * распознанное ранее прочитанным.
   */
  forget(): void;
  stop(): void;
};

/** Пауза без речи, после которой фраза считается законченной. */
const QUIET_MS = 1300;

/**
 * Постоянное слушание: распознавание не выключается, фраза уходит в
 * onUtterance после паузы тишины, сессия автоматически перезапускается.
 * Кнопка микрофона только включает и выключает этот режим.
 */
export function listenAlways(handlers: {
  onInterim: (text: string) => void;
  onUtterance: (text: string) => void;
  onError: (message: string) => void;
}): AlwaysMic | null {
  if (!Ctor) {
    handlers.onError("Этот браузер не распознаёт речь. Откройте чат в Chrome, Edge или Safari либо напишите текстом.");
    return null;
  }

  const r = new Ctor();
  r.lang = "ru-RU";
  r.interimResults = true;
  r.continuous = true;

  let finalText = "";
  let interimText = "";
  // Сколько результатов распознавания уже учтено. Сессия в режиме continuous
  // живёт долго и на каждое событие отдаёт весь список: без этого счётчика
  // произнесённое ранее добавлялось бы к новой фразе вторично.
  let seenResults = 0;
  let resultCount = 0;
  let paused = true;
  let stopped = false;
  let quietTimer = 0;
  let restartTimer = 0;
  let saidUnavailable = false;

  const reset = () => {
    finalText = "";
    interimText = "";
    if (quietTimer) {
      clearTimeout(quietTimer);
      quietTimer = 0;
    }
    handlers.onInterim("");
  };

  const commit = () => {
    const text = (finalText + interimText).replace(/\s+/g, " ").trim();
    // Все результаты сессии уже учтены: seenResults сбрасывать нельзя —
    // постоянная сессия на каждом onresult отдаёт весь список с начала, и
    // обнулённый счётчик отправлял бы уже сказанную фразу вторым ходом
    // (агент отвечал на собственный повторённый вопрос в петлю).
    seenResults = resultCount;
    reset();
    if (text) handlers.onUtterance(text);
  };

  const armQuiet = () => {
    if (quietTimer) clearTimeout(quietTimer);
    quietTimer = window.setTimeout(commit, QUIET_MS);
  };

  const start = () => {
    if (stopped || paused) return;
    // Новая сессия нумерует результаты с нуля — и счётчик начинается заново,
    // иначе хвост старой сессии проглотит начало новой.
    seenResults = 0;
    try {
      r.start();
    } catch {
      /* сессия уже запущена */
    }
  };

  r.onresult = (e) => {
    if (paused || stopped) return;
    resultCount = e.results.length;
    interimText = "";
    for (let i = seenResults; i < e.results.length; i++) {
      const res = e.results[i];
      if (!res.isFinal) {
        interimText += res[0].transcript;
        continue;
      }
      finalText += `${res[0].transcript} `;
      seenResults = i + 1;
    }
    handlers.onInterim((finalText + interimText).replace(/\s+/g, " ").trim());
    armQuiet();
  };

  r.onerror = (e) => {
    if (e.error === "aborted" || e.error === "no-speech") return;
    const message = ERRORS[e.error];
    if (!message) return;
    if (e.error === "network" && saidUnavailable) return;
    if (e.error === "network") saidUnavailable = true;
    if (e.error === "not-allowed" || e.error === "service-not-allowed" || e.error === "audio-capture") {
      paused = true; // без жеста/микрофона перезапуски бессмысленны
    }
    handlers.onError(message);
  };

  r.onend = () => {
    if (stopped || paused) return;
    commit(); // сессия закрылась — фраза, если была, должна уйти
    restartTimer = window.setTimeout(start, 150);
  };

  return {
    resume() {
      if (stopped || !paused) return; // уже слушает — не сбрасываем интерим
      paused = false;
      reset();
      start();
    },
    forget() {
      seenResults = resultCount;
      reset();
    },
    pause() {
      paused = true;
      seenResults = resultCount;
      if (restartTimer) {
        clearTimeout(restartTimer);
        restartTimer = 0;
      }
      reset();
      try {
        r.abort();
      } catch {
        /* сессия не запущена */
      }
    },
    stop() {
      stopped = true;
      paused = true;
      if (quietTimer) clearTimeout(quietTimer);
      if (restartTimer) clearTimeout(restartTimer);
      try {
        r.abort();
      } catch {
        /* сессия не запущена */
      }
    },
  };
}
