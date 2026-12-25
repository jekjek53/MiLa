import type { Mood } from "../face/expressions";

const ITEMS: [Mood, string][] = [
  ["smile", "Улыбка"],
  ["surprise", "Удивление"],
  ["concern", "Сочувствие"],
  ["think", "Раздумье"],
  ["serious", "Строгость"],
];

export function MoodStrip({ held, onChange }: { held: Mood | null; onChange: (m: Mood | null) => void }) {
  return (
    <div className="mood-strip" role="group" aria-label="Мимика">
      {ITEMS.map(([mood, label]) => (
        <button key={mood} aria-pressed={held === mood} onClick={() => onChange(held === mood ? null : mood)}>
          {label}
        </button>
      ))}
    </div>
  );
}
