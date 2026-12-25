import { useEffect, useRef } from "react";
import type { Message, Phase, Progress } from "../agent/useAgent";
import { CHARACTERS } from "../characters";

function Spoken({ message, progress }: { message: Extract<Message, { role: "agent" }>; progress: Progress }) {
  const live = progress?.id === message.id ? progress : null;
  return (
    <p className="agent-text">
      {message.segments.map((seg, i) =>
        seg.text.split(/(?<=\s)/).reduce<{ at: number; out: React.ReactNode[] }>(
          (acc, word) => {
            const ahead = live ? i > live.segment || (i === live.segment && acc.at > live.char) : false;
            acc.out.push(
              <span key={`${i}-${acc.at}`} className={ahead ? "word is-ahead" : "word"}>
                {word}
              </span>,
            );
            acc.at += word.length;
            return acc;
          },
          { at: 0, out: i ? [" "] : [] },
        ).out,
      )}
    </p>
  );
}

type Props = { messages: Message[]; progress: Progress; phase: Phase; interim: string };

export function Messages({ messages, progress, phase, interim }: Props) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    el?.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [messages.length, phase, interim]);

  return (
    <div ref={box} className="messages" role="log" aria-live="polite" tabIndex={0} aria-label="Переписка">
      <div className="messages-inner">
        {messages.map((m) =>
          m.role === "user" ? (
            <p key={m.id} className="user-text">
              {m.text}
            </p>
          ) : (
            <div key={m.id} className="agent-turn" data-speaker={m.speaker}>
              <span className="agent-turn-label">{CHARACTERS[m.speaker].name}</span>
              <Spoken message={m} progress={progress} />
            </div>
          ),
        )}
        {phase === "listening" && <p className="user-text is-interim">{interim || "Говорите…"}</p>}
      </div>
    </div>
  );
}
