import { useCallback, useEffect, useRef, useState } from "react";
import { CHARACTERS, savedCharacter, STORAGE_KEY, type Character, type CharacterId } from "../characters";
import type { Mood } from "../face/expressions";
import type { FaceController } from "../face/FaceController";
import { isBargeIn, isEchoReply, isRepeatBurst } from "./bargeIn";
import { getReply, type Turn } from "./brain";
import { listenAlways, type AlwaysMic } from "./listen";
import { loadSettings, saveSettings, type VoiceSettings } from "../settings";
import { russianVoice, Speaker, type Segment } from "./speech";

export type Phase = "idle" | "listening" | "thinking" | "speaking";

/** Отладочный хэндл: управление разговором из консоли и смоук-теста (только dev). */
type AgentDebug = {
  setPhase: (phase: Phase) => void;
  setHeld: (mood: Mood | null) => void;
  shown: () => Mood;
  /** Текущая фаза разговора — смоук ждёт её, а не таймауты. */
  phase: () => Phase;
  /** Имитация строки с микрофона: true, если речь прервана. */
  heard: (text: string) => boolean;
  /** Сколько раз за сессию речь реально перебили. */
  interrupts: () => number;
  /** Что агент успел произнести — вход для фильтра эха. */
  spoken: () => string;
  /** Весь текст текущей (или только что оконченной) реплики — эталон эха. */
  echo: () => string;
};
export type Message =
  | { id: number; role: "user"; text: string }
  | { id: number; role: "agent"; speaker: CharacterId; segments: Segment[] };
/** До какого места агент уже договорил текущее сообщение */
export type Progress = { id: number; segment: number; char: number } | null;

const greeting = (character: Character, id: number): Message => ({
  id,
  role: "agent",
  speaker: character.id,
  segments: [{ text: character.greeting }],
});

export function useAgent() {
  const first = useRef<CharacterId>(savedCharacter());
  const rig = useRef<FaceController | null>(null);
  const speaker = useRef(new Speaker());
  const mic = useRef<AlwaysMic | null>(null);
  const turn = useRef(0);
  const nextId = useRef(1);
  const bargeCount = useRef(0);
  /** последний отправленный ход — вход для дедупа петли (isRepeatBurst) */
  const lastSent = useRef({ text: "", at: 0 });

  const [characterId, setCharacterId] = useState<CharacterId>(first.current);
  const character = CHARACTERS[characterId];
  const [messages, setMessages] = useState<Message[]>(() => [greeting(CHARACTERS[first.current], 0)]);
  const [phase, setPhase] = useState<Phase>("idle");
  const [progress, setProgress] = useState<Progress>(null);
  const [held, setHeld] = useState<Mood | null>(null);
  const [mood, setMood] = useState<Mood>("smile");
  const [typing, setTyping] = useState(false);
  const [interim, setInterim] = useState("");
  const [notice, setNotice] = useState("");
  const [voiceOn, setVoiceOn] = useState(true);
  const [hasVoice, setHasVoice] = useState(true);
  const [micOn, setMicOn] = useState(true);
  const [settings, setSettings] = useState<VoiceSettings>(loadSettings);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const phaseRef = useRef<Phase>("idle");
  phaseRef.current = phase;

  const updateSettings = useCallback((patch: Partial<VoiceSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!("speechSynthesis" in window)) return setHasVoice(false);
    const check = () => setHasVoice(russianVoice() !== null);
    check();
    const t = setTimeout(check, 1500); // список голосов приходит не сразу
    speechSynthesis.addEventListener("voiceschanged", check);
    return () => {
      clearTimeout(t);
      speechSynthesis.removeEventListener("voiceschanged", check);
    };
  }, []);

  // Лицо следует за состоянием разговора.
  const shown: Mood = phase === "listening" ? "listen" : phase === "thinking" ? "think" : (held ?? (typing && phase === "idle" ? "read" : mood));
  const shownRef = useRef(shown);
  shownRef.current = shown;
  useEffect(() => rig.current?.setMood(shown), [shown]);

  // DEV-контур: смоук-тест переключает фазу тем же путём, что и UI. Напрямую
  // дёргать rig.setMood бесполезно — этот эффект перезапишет её своим shown,
  // а через 4.5 с mood вообще сбрасывается на calm.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const w = window as unknown as { faceAgent?: AgentDebug };
    w.faceAgent = {
      setPhase,
      setHeld,
      shown: () => shownRef.current,
      phase: () => phaseRef.current,
      heard: (text: string) => bargeInRef.current?.(text) === true,
      interrupts: () => bargeCount.current,
      spoken: () => speaker.current.spokenSoFar,
      echo: () => speaker.current.echoText,
    };
    return () => {
      w.faceAgent = undefined;
    };
  }, [setPhase, setHeld]);

  const attach = useCallback((r: FaceController | null) => {
    rig.current = r;
    r?.setMood(shownRef.current);
  }, []);

  useEffect(() => {
    if (phase !== "idle" || mood === "calm") return;
    const t = setTimeout(() => setMood("calm"), 4500);
    return () => clearTimeout(t);
  }, [phase, mood]);

  const interrupt = useCallback(() => {
    turn.current++;
    speaker.current.stop();
    rig.current?.setMouth(null);
    setProgress(null);
    setPhase("idle");
  }, []);

  useEffect(
    () => () => {
      turn.current++;
      speaker.current.stop();
      mic.current?.stop();
      mic.current = null;
    },
    [],
  );

  const send = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      if (!text) return;
      // страховка от зацикливания: один и тот же вопрос дважды подряд —
      // это повтор от механики (STT/эхо/фазы), а не новый ход
      const now = Date.now();
      if (isRepeatBurst(text, lastSent.current.text, lastSent.current.at, now)) return;
      lastSent.current = { text, at: now };
      interrupt();
      const my = turn.current;
      setNotice("");
      setHeld(null);
      setTyping(false);
      const history: Turn[] = messages.map((m) => (m.role === "user" ? { role: "user", text: m.text } : { role: "agent", text: m.segments.map((x) => x.text).join(" ") }));
      setMessages((m) => [...m, { id: nextId.current++, role: "user", text }]);
      setPhase("thinking");
      try {
        const reply = await getReply(text, history, character.name, settings.verbosity);
        if (my !== turn.current) return;
        const id = nextId.current++;
        setMessages((m) => [...m, { id, role: "agent", speaker: character.id, segments: reply.segments }]);
        setProgress({ id, segment: 0, char: 0 });
        setPhase("speaking");
        let words = 0;
        const done = await speaker.current.speak(reply.segments, voiceOn, {
          onSegment: (_, seg) => setMood(seg.mood ?? "calm"),
          onMouth: (shape) => my === turn.current && rig.current?.setMouth(shape),
          onWord: (segment, char) => {
            if (my !== turn.current) return;
            setProgress({ id, segment, char });
            if (words++ % 3 === 0) rig.current?.accent(.6 + Math.random() * .6);
          },
        }, character.voice, settings.ttsProvider);
        if (!done || my !== turn.current) return;
        setProgress(null);
        setMood(reply.after ?? "calm");
        setPhase("idle");
      } catch {
        if (my !== turn.current) return;
        setPhase("idle");
        setNotice("Ответ не пришёл. Отправьте сообщение ещё раз.");
      }
    },
    [character, interrupt, messages, settings.verbosity, settings.ttsProvider, voiceOn],
  );

  const sendRef = useRef(send);
  sendRef.current = send;

  /**
   * Перебивание голосом: строка, пришедшая, пока агент говорит. Короткие
   * команды («стоп») и любые две нерповторённые слова обрывают озвучку и
   * уходят как новый ход; дословное эхо фразы агента игнорируется — иначе
   * разговор глушил бы сам себя.
   */
  const tryBargeIn = useCallback((text: string): boolean => {
    const heard = text.trim();
    if (!heard || phaseRef.current !== "speaking" || !settingsRef.current.bargeIn) return false;
    // Эталон — весь текст реплики, а не только «сколько уже сказано»: на
    // браузерных голосах оценка отстаёт от звука, и без эталона агент
    // перебивал сам себя.
    if (!isBargeIn(heard, speaker.current.spokenSoFar, { reply: speaker.current.echoText })) return false;
    bargeCount.current += 1;
    // Следующие слова этого же вдоха не перезапускают ход: без этой строки
    // interim-обновления (каждые ~200 мс) обрывали бы запрос друг друга.
    phaseRef.current = "thinking";
    mic.current?.forget(); // эта же фраза не должна уйти вторым ходом
    void sendRef.current(heard);
    return true;
  }, []);
  const bargeInRef = useRef(tryBargeIn);
  bargeInRef.current = tryBargeIn;

  /**
   * Слушаем постоянно (как VAD в нашем боте): пауза — только пока агент
   * говорит. С включённым перебиванием микрофон работает и во время озвучки,
   * поэтому решение принимает tryBargeIn.
   */
  useEffect(() => {
    const listenWhileSpeaking = settings.bargeIn;
    if (!micOn || (phase === "speaking" && !listenWhileSpeaking)) {
      mic.current?.pause();
      return;
    }
    if (!mic.current) {
      mic.current = listenAlways({
        onInterim: (text) => {
          setInterim(text);
          // активное слушание: лицо реагирует, пока человек ещё говорит
          if (text) rig.current?.userActivity?.();
          setPhase((p) => (p === "thinking" || p === "speaking" ? p : text ? "listening" : "idle"));
          if (phaseRef.current === "speaking") void bargeInRef.current?.(text);
        },
        onUtterance: (text) => {
          setInterim("");
          const speaking = phaseRef.current === "speaking";
          setPhase((p) => (p === "listening" ? "idle" : p));
          if (!text) return;
          // Пока агент говорит, реплика проходит только через фильтр
          // перебивания: собственное эхо из колонок разговором не считается.
          // Фаза кончается раньше, чем распознавание финализирует фразу
          // (1,3 с тишины), поэтому хвост озвучки приходит уже в idle —
          // без этой же проверки агент отвечал бы сам себе в петле.
          if (speaking) void bargeInRef.current?.(text);
          else if (!isEchoReply(text, speaker.current.spokenSoFar, { reply: speaker.current.echoText })) {
            void sendRef.current(text);
          }
        },
        onError: (message) => {
          setNotice(message);
          setMicOn(false); // браузер запретил без жеста — включим кнопкой
        },
      });
      if (!mic.current) {
        setMicOn(false);
        return;
      }
    }
    mic.current.resume();
  }, [micOn, phase, settings.bargeIn]);

  const toggleListen = useCallback(() => {
    setNotice("");
    if (micOn) mic.current?.pause();
    else setMicOn(true); // эффект выше перезапустит слушание — клик уже жест
  }, [micOn]);

  const selectCharacter = useCallback((id: CharacterId) => {
    if (id === characterId) return;
    interrupt();
    setInterim("");
    setHeld(null);
    setMood("smile");
    setTyping(false);
    setNotice("");
    setCharacterId(id);
    setMessages((list) => [...list, greeting(CHARACTERS[id], nextId.current++)]);
    try {
      localStorage.setItem(STORAGE_KEY, id);
    } catch { /* private mode may block storage */ }
  }, [characterId, interrupt]);

  const toggleVoice = useCallback(() => {
    interrupt();
    setVoiceOn((v) => !v);
  }, [interrupt]);

  return { character, selectCharacter, attach, messages, phase, progress, held, setHeld, setTyping, interim, notice, voiceOn, hasVoice, toggleVoice, micOn, toggleListen, send, interrupt, settings, updateSettings };
}
