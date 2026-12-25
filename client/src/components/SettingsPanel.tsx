import { useEffect, useState } from "react";
import {
  API_BASE,
  TTS_PROVIDERS,
  type TtsProvider,
  type Verbosity,
  type VoiceSettings,
} from "../settings";

type Props = {
  settings: VoiceSettings;
  onChange: (patch: Partial<VoiceSettings>) => void;
  onClose: () => void;
};

type MemoryStats = {
  messages: number;
  facts: number;
  slights: number;
  summary_chars: number;
};

const VERBOSITY: { id: Verbosity; label: string; hint: string }[] = [
  { id: "short", label: "Коротко", hint: "1–3 предложения" },
  { id: "detailed", label: "Подробно", hint: "5–8 предложений" },
];

function OptionGroup({
  caption,
  children,
}: {
  caption: string;
  children: React.ReactNode;
}) {
  return (
    <div className="settings-group">
      <span className="settings-caption">{caption}</span>
      <div className="settings-options">{children}</div>
    </div>
  );
}

export function SettingsPanel({ settings, onChange, onClose }: Props) {
  const [memory, setMemory] = useState<MemoryStats | null>(null);
  const [busy, setBusy] = useState(false);

  const loadStats = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/memory`);
      if (res.ok) setMemory((await res.json()) as MemoryStats);
      else setMemory(null);
    } catch {
      setMemory(null);
    }
  };

  useEffect(() => {
    void loadStats();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const clearMemory = async () => {
    if (!window.confirm("Стереть память бота: историю, факты и сводку?")) return;
    setBusy(true);
    try {
      const res = await fetch(`${API_BASE}/api/memory/clear`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      if (res.ok) await loadStats();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-panel" role="dialog" aria-label="Настройки голоса">
      <div className="settings-top">
        <span className="settings-title">НАСТРОЙКИ ГОЛОСА</span>
        <button type="button" className="settings-close" onClick={onClose} aria-label="Закрыть настройки">
          ×
        </button>
      </div>

      <OptionGroup caption="ДВИЖОК">
        {TTS_PROVIDERS.map((provider) => (
          <button
            key={provider.id}
            type="button"
            className="settings-option"
            aria-pressed={settings.ttsProvider === provider.id}
            onClick={() => onChange({ ttsProvider: provider.id as TtsProvider })}
          >
            {provider.label}
          </button>
        ))}
        {settings.ttsProvider !== "browser" && (
          <p className="settings-note">Синтез идёт через наш сервер (бот на порту 7860).</p>
        )}
      </OptionGroup>

      <OptionGroup caption="ДЛИНА ОТВЕТА">
        {VERBOSITY.map((option) => (
          <button
            key={option.id}
            type="button"
            className="settings-option"
            title={option.hint}
            aria-pressed={settings.verbosity === option.id}
            onClick={() => onChange({ verbosity: option.id })}
          >
            {option.label}
          </button>
        ))}
      </OptionGroup>

      <OptionGroup caption="ПЕРЕБИВАНИЕ">
        <button
          type="button"
          className="settings-option"
          aria-pressed={settings.bargeIn}
          onClick={() => onChange({ bargeIn: !settings.bargeIn })}
        >
          {settings.bargeIn ? "Слушать, пока говорю" : "Молчать, пока говорю"}
        </button>
        <p className="settings-note">
          {settings.bargeIn
            ? "Скажите «стоп» или начните свою фразу — агент замолчит и ответит. Одно случайное слово речь не прервёт: оно похоже на эхо из колонок."
            : "Микрофон глушится на время ответа, перебить можно только кнопкой."}
        </p>
      </OptionGroup>

      <OptionGroup caption="ПАМЯТЬ">
        <p className="settings-note">
          {memory
            ? `Хранится ${memory.messages} реплик, ${memory.facts} фактов, сводка ${memory.summary_chars} симв.`
            : "Память недоступна — сервер не отвечает."}
        </p>
        <button
          type="button"
          className="settings-option"
          onClick={() => void clearMemory()}
          disabled={busy}
        >
          {busy ? "Стираю…" : "Очистить память"}
        </button>
      </OptionGroup>
    </div>
  );
}
