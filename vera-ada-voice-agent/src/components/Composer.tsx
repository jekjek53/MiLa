import { useEffect, useRef, useState } from "react";
import { ArrowUp, Mic, Square } from "lucide-react";
import type { Phase } from "../agent/useAgent";

const STARTERS = ["Что ты умеешь?", "Расскажи шутку", "Удивись"];

type Props = {
  phase: Phase;
  notice: string;
  fresh: boolean;
  micOn: boolean;
  onSend: (t: string) => void;
  onMic: () => void;
  onStop: () => void;
  onTyping: (v: boolean) => void;
};

export function Composer({ phase, notice, fresh, micOn, onSend, onMic, onStop, onTyping }: Props) {
  const [text, setText] = useState("");
  const idle = useRef(0);
  useEffect(() => () => clearTimeout(idle.current), []);

  const change = (v: string) => {
    setText(v);
    onTyping(v.length > 0);
    clearTimeout(idle.current);
    idle.current = window.setTimeout(() => onTyping(false), 1600);
  };
  const submit = () => {
    if (!text.trim()) return;
    clearTimeout(idle.current);
    onSend(text);
    setText("");
  };

  const listening = phase === "listening";
  const busy = phase === "speaking" || phase === "thinking";

  return (
    <div className="composer">
      {notice && (
        <p className="mb-3 text-[15px] text-alert" role="alert">
          {notice}
        </p>
      )}
      {fresh && !notice && (
        <div className="mb-3 flex flex-wrap gap-2">
          {STARTERS.map((t) => (
            <button key={t} className="starter" onClick={() => onSend(t)}>
              {t}
            </button>
          ))}
        </div>
      )}
      <form
        className="field"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          value={text}
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && busy && onStop()}
          placeholder={listening ? "Слушаю…" : "Сообщение"}
          aria-label="Сообщение"
          disabled={listening}
          enterKeyHint="send"
        />
        {text.trim() ? (
          <button type="submit" className="main-btn" aria-label="Отправить">
            <ArrowUp size={22} />
          </button>
        ) : busy ? (
          <button type="button" className="main-btn" onClick={onStop} aria-label="Остановить ответ">
            <Square size={17} fill="currentColor" />
          </button>
        ) : (
          <button
            type="button"
            className={micOn ? "main-btn is-live" : "main-btn"}
            onClick={onMic}
            aria-pressed={micOn}
            aria-label={micOn ? "Выключить слушание" : "Включить слушание"}
            title={micOn ? "Слушаю постоянно — нажмите, чтобы выключить" : "Включить слушание"}
          >
            <Mic size={22} />
          </button>
        )}
      </form>
    </div>
  );
}
