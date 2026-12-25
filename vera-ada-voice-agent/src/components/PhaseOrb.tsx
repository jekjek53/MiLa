import type { Phase } from "../agent/useAgent";

/**
 * Индикатор состояния агента: одно кольцо-якорь остаётся на месте,
 * а внутренняя форма меняется состоянием — idle → listening → thinking →
 * speaking. Слои не исчезают и не появляются рывком: каждый уходит/приходит
 * через прозрачность, поэтому переход выглядит как морф, а не замена.
 */
export function PhaseOrb({ phase }: { phase: Phase }) {
  return (
    <span className="orb" data-state={phase} aria-hidden="true">
      <span className="orb-ring" />
      <span className="orb-dot" />
      <span className="orb-pulse" />
      <span className="orb-arc" />
      <span className="orb-bars">
        <i />
        <i />
        <i />
        <i />
      </span>
    </span>
  );
}