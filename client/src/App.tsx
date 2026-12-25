import { useState } from "react";
import { ArrowLeftRight, Maximize2, Minimize2, SlidersHorizontal, Volume2, VolumeX } from "lucide-react";
import { useAgent, type Phase } from "./agent/useAgent";
import { CharacterPicker } from "./components/CharacterPicker";
import { Composer } from "./components/Composer";
import { Messages } from "./components/Messages";
import { MoodStrip } from "./components/MoodStrip";
import { PhaseOrb } from "./components/PhaseOrb";
import { SettingsPanel } from "./components/SettingsPanel";
import { AgentFace } from "./face/AgentFace";

const STATUS: Record<Phase, string> = {
  idle: "На связи",
  listening: "Слушает вас",
  thinking: "Думает",
  speaking: "Говорит",
};

export default function App() {
  const a = useAgent();
  const [compact, setCompact] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const muted = !a.voiceOn;

  return (
    <div className={compact ? "app is-compact" : "app"} data-character={a.character.id}>
      <section className="face" aria-label={`Портрет персонажа ${a.character.name}`}>
        <AgentFace
          key={a.character.id}
          characterId={a.character.id}
          onReady={a.attach}
          label={`${a.character.name}, голосовой агент`}
        />
        <div className="face-topbar">
          <CharacterPicker selected={a.character.id} onSelect={a.selectCharacter} />
        </div>
        <div className="face-tools">
          <MoodStrip held={a.held} onChange={a.setHeld} />
        </div>
      </section>

      <main className="chat">
        <header className="chat-head">
          <div className="min-w-0">
            <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.015em]">{a.character.name}</h1>
            <div className="status-line" role="status">
              <PhaseOrb phase={a.phase} />
              <p className="status-text" key={a.phase}>
                {STATUS[a.phase]}
                {a.voiceOn && !a.hasVoice && a.phase === "idle" ? ", без звука: в системе нет русского голоса" : ""}
              </p>
            </div>
          </div>
          <div className="relative ml-auto flex shrink-0 gap-1">
            <button
              className="icon-btn compact-switch"
              onClick={() => a.selectCharacter(a.character.id === "vera" ? "mila" : "vera")}
              aria-label={`Сменить персонажа на ${a.character.id === "vera" ? "Милу" : "Веру"}`}
              title="Сменить персонажа"
            >
              <ArrowLeftRight size={20} />
            </button>
            <button className="icon-btn" onClick={a.toggleVoice} aria-pressed={muted} aria-label={muted ? "Включить голос" : "Выключить голос"} title={muted ? "Включить голос" : "Выключить голос"}>
              {muted ? <VolumeX size={20} /> : <Volume2 size={20} />}
            </button>
            <button className="icon-btn" onClick={() => setCompact((c) => !c)} aria-label={compact ? "Развернуть портрет" : "Свернуть портрет в чат"} title={compact ? "Развернуть портрет" : "Свернуть портрет в чат"}>
              {compact ? <Maximize2 size={20} /> : <Minimize2 size={20} />}
            </button>
            <button
              className="icon-btn"
              onClick={() => setSettingsOpen((o) => !o)}
              aria-expanded={settingsOpen}
              aria-label="Настройки голоса"
              title="Настройки голоса"
            >
              <SlidersHorizontal size={20} />
            </button>
            {settingsOpen && (
              <SettingsPanel settings={a.settings} onChange={a.updateSettings} onClose={() => setSettingsOpen(false)} />
            )}
          </div>
        </header>

        <Messages messages={a.messages} progress={a.progress} phase={a.phase} interim={a.interim} />

        <Composer
          phase={a.phase}
          notice={a.notice}
          fresh={a.messages.length === 1}
          micOn={a.micOn}
          onSend={a.send}
          onMic={a.toggleListen}
          onStop={a.interrupt}
          onTyping={a.setTyping}
        />
      </main>
    </div>
  );
}
