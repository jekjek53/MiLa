import { CHARACTER_ORDER, CHARACTERS, type CharacterId } from "../characters";

type Props = { selected: CharacterId; onSelect: (id: CharacterId) => void };

export function CharacterPicker({ selected, onSelect }: Props) {
  return (
    <div className="character-picker" role="group" aria-label="Выбор персонажа">
      <span className="character-picker-caption">ПЕРСОНАЖ</span>
      <div className="character-picker-options">
        {CHARACTER_ORDER.map((id) => {
          const character = CHARACTERS[id];
          return (
            <button
              key={id}
              type="button"
              className="character-option"
              aria-pressed={selected === id}
              onClick={() => onSelect(id)}
              title={`${character.name} — ${character.subtitle}`}
            >
              <img src={character.portrait} alt="" />
              <span>{character.name}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
