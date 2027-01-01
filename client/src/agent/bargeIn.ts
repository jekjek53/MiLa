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

/**
 * Кандидат — кусок произносимого текста, идущий подряд. Тот же смысл, что у
 * echoScore, но без зависимости от того, *сколько* агент уже сказала.
 *
 * Эхо из колонок опаздывает за голосом на пару слов, а `spokenSoFar` — это
 * оценка по таймлайну, а не реальная позиция голоса: в Edge/Edgle на
 * «натуральных» голосах boundary-событий нет вовсе, и оценка отстаёт. Тогда
 * окно последних 14 слов мимо промахивается, и собственная речь агента
 * выглядит перебиванием: она обрывает себя и генерирует новый ответ.
 *
 * Против этого работает другое свойство — эхо обязано быть подстрокой того,
 * что агент говорит, а реплика человека подстрокой не бывает. Сравнение идёт
 * по скользящему окну: порядок слов должен совпадать, проглотить распознавание
 * может одно-два слова.
 */
export function isVerbatimRun(candidate: string, text: string, minShare = 0.8): boolean {
  const cw = normalize(candidate);
  const tw = normalize(text);
  if (cw.length < 2 || tw.length < cw.length) return false;
  // одно-два слова совпадают со случайной фразой слишком легко: для них —
  // только точное позиционное совпадение, без права на пропуск
  const skip = cw.length >= 3 ? 2 : 0;
  for (let s = 0; s < tw.length; s++) {
    let hit = 0;
    let i = 0;
    let t = s;
    let gaps = 0;
    while (i < cw.length && t < tw.length) {
      // Распознавание рвёт фразу на паузе: из «с наступившим» в микрофон
      // приходит «с насту», и точное сравнение такого хвоста не пропускает.
      // Поэтому последнее слово кандидата может быть началом слова ответа.
      const last = i === cw.length - 1;
      if (tw[t] === cw[i] || (last && cw[i].length >= 1 && tw[t].startsWith(cw[i]))) {
        hit++;
        i++;
        t++;
        continue;
      }
      if (gaps < skip) {
        gaps++; // распознавание проглотило слово оригинала
        t++;
        continue;
      }
      break;
    }
    if (hit / cw.length >= minShare) return true;
  }
  return false;
}

export type BargeOptions = {
  /** сколько слов нужно, чтобы вообще считать это репликой */
  minWords?: number;
  /** доля совпадения с озвучкой, выше которой это эхо */
  maxEcho?: number;
  /** весь текст текущей реплики: эхо узнаём и когда оценка spoken отстала */
  reply?: string;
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
  if (options.reply && isVerbatimRun(candidate, options.reply)) return false;
  return words.length >= minWords && echoScore(candidate, spoken) < maxEcho;
}

/** Текст, произнесённый к текущему слову: сегменты до + префикс текущего. */
export function spokenPrefix(segments: string[], segment: number, chars: number): string {
  const done = segments.slice(0, Math.max(0, segment)).join(" ");
  const current = segments[Math.max(0, segment)] ?? "";
  return `${done} ${current.slice(0, Math.max(0, chars))}`.trim();
}

/**
 * Распознавание финализирует фразу через 1,3 с тишины (`listen.ts`), а фаза
 * `speaking` кончается вместе с озвучкой — поэтому последние слова самого
 * агента приходят в микрофон уже в ветке idle и ушли бы как ход пользователя:
 * агент отвечал бы сам себе и заводил петлю. Эхо узнаём так же, как при
 * перебивании: доля слов кандида, взятых из хвоста произнесённого.
 *
 * Одиночное слово эхом не считаем — «привет» может повторить и человек.
 */
export function isEchoReply(
  candidate: string,
  spoken: string,
  options: number | { maxEcho?: number; reply?: string } = {},
): boolean {
  const o = typeof options === "number" ? { maxEcho: options } : options;
  const maxEcho = o.maxEcho ?? 0.6;
  if (normalize(candidate).length < 2) return false; // одиночное слово — человек
  if (o.reply && isVerbatimRun(candidate, o.reply)) return true;
  if (!spoken) return false;
  return echoScore(candidate, spoken) >= maxEcho;
}

/**
 * Тот же вопрос пришёл второй раз за короткое время — это петля
 * (распознавание повторно отдало результат, эхо из колонок, баг фазы),
 * а не новый ход. Страховка от повторной отправки одного и того же текста
 * независимо от того, какой именно контур зациклился.
 *
 * Короткие реплики («да», «угу») не фильтруем: человек действительно может
 * повторить одно слово, а вот «назови столицу Франции» дважды подряд за
 * окно — почти наверняка повтор от механики, а не от него.
 */
export function isRepeatBurst(
  candidate: string,
  lastText: string,
  lastAt: number,
  now: number,
  windowMs = 8000,
): boolean {
  const text = candidate.trim();
  if (normalize(text).length < 2) return false; // одиночное слово человек может повторить сам
  return text === lastText && now - lastAt < windowMs;
}
