import { useCallback, useEffect, useRef, useState } from "react";
import { CHARACTERS, savedCharacter, STORAGE_KEY, type Character, type CharacterId } from "../characters";
import type { Mood } from "../face/expressions";
import type { FaceController } from "../face/FaceController";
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
    w.faceAgent = { setPhase, setHeld, shown: () => shownRef.current };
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

  // Слушаем постоянно (как VAD в нашем боте): пауза — только пока агент говорит.
  useEffect(() => {
    if (!micOn || phase === "speaking") {
      mic.current?.pause();
      return;
    }
    if (!mic.current) {
      mic.current = listenAlways({
        onInterim: (text) => {
          setInterim(text);
          setPhase((p) => (p === "thinking" || p === "speaking" ? p : text ? "listening" : "idle"));
        },
        onUtterance: (text) => {
          setInterim("");
          setPhase((p) => (p === "listening" ? "idle" : p));
          if (text) void sendRef.current(text);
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
  }, [micOn, phase]);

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
