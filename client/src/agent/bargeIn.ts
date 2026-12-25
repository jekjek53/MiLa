/**
 * Перебивание: агент говорит, пользователь вставляет слово.
 *
 * Пока микрофон глушат на время речи (так было раньше), перебить можно только
 * кнопкой. Если его не глушить, распознавание начинает слушать *саму себя*:
 * реплику агента из динамиков. Энергия тут не помощник — голос агента из
 * колонки громче шёпота пользователя у микрофона, а отличить их по уровню
 * нельзя. Отличить можно по содержанию: эхо — это дословная копия того, что
 * агент только что произнёс, а реплика человека этим не будет.
 *
 * Отсюда весь модуль: две чистые функции, которые можно тестировать без
 * браузера, и никакого AudioContext.
 */

const STOP_WORDS = new Set([
  "стоп",
  "стой",
  "постой",
  "остановись",
  "останови",
  "прекрати",
  "хватит",
  "молчи",
  "pause",
  "stop",
]);

/** буквы в нижний регистр, ё -> е, всё остальное — разделители */
export function normalize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/ё/g, "е")
    .split(/[^a-zа-я0-9]+/gi)
    .filter(Boolean);
}

/**
 * Насколько `candidate` похож на эхо того, что уже звучит.
 *
 * Считаем долю слов кандидата, которые встречаются в последних `tail` словах
 * произнесённой речи: эхо идёт за озвучкой с задержкой в пару слов, поэтому
 * окно маленькое, а не весь текст реплики — иначе длинный ответ агента сделал бы
 * похожим на эхо что угодно.
 */
export function echoScore(candidate: string, spoken: string, tail = 14): number {
  const words = normalize(candidate);
  if (!words.length) return 1; // пустой результат — не реплика пользователя
  const heard = new Set(normalize(spoken).slice(-tail));
  if (!heard.size) return 0;
  let hit = 0;
  for (const w of words) if (heard.has(w)) hit++;
  return hit / words.length;
}

export type BargeOptions = {
  /** сколько слов нужно, чтобы вообще считать это репликой */
  minWords?: number;
  /** доля совпадения с озвучкой, выше которой это эхо */
  maxEcho?: number;
};

/**
 * Прерывать ли речь агента из-за распознанного текста.
 *
 * Одно слово-команда («стоп», «постой») достаточно: ждать два слова, когда
 * человек просит замолчать, — значит спорить с ним. Всё остальное требует
 * минимум двух слов и несовпадения с эхом.
 */
export function isBargeIn(candidate: string, spoken: string, options: BargeOptions = {}): boolean {
  const minWords = options.minWords ?? 2;
  const maxEcho = options.maxEcho ?? 0.6;
  const words = normalize(candidate);
  if (!words.length) return false;
  if (words.length === 1) return STOP_WORDS.has(words[0]);
  return words.length >= minWords && echoScore(candidate, spoken) < maxEcho;
}

/** Текст, произнесённый к текущему слову: сегменты до + префикс текущего. */
export function spokenPrefix(segments: string[], segment: number, chars: number): string {
  const done = segments.slice(0, Math.max(0, segment)).join(" ");
  const current = segments[Math.max(0, segment)] ?? "";
  return `${done} ${current.slice(0, Math.max(0, chars))}`.trim();
}
