import type { Mood } from "../face/expressions";
import { API_BASE, type Verbosity } from "../settings";
import type { Segment } from "./speech";

export type Turn = { role: "user" | "agent"; text: string };
export type Reply = { segments: Segment[]; after?: Mood };

const s = (text: string, mood?: Mood): Segment => ({ text, mood });
const pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];

/** Короткий режим: не больше двух фраз, каждая — одно предложение. */
function firstSentence(text: string): string {
  const m = text.match(/^[^.!?…]*[.!?…]+/);
  return (m?.[0] ?? text).trim();
}

function fit(reply: Reply, verbosity: Verbosity): Reply {
  if (verbosity !== "short") return reply;
  const segments = reply.segments.slice(0, 2).map((seg) => ({ ...seg, text: firstSentence(seg.text) }));
  return segments.length ? { ...reply, segments } : reply;
}

/** Грубая эвристика: мимика по смыслу ответа модели. */
function moodOf(text: string): Mood {
  const t = text.toLowerCase();
  if (/груст|жаль|плохо|извин|увы|конечно, что/.test(t)) return "concern";
  if (/ого|правда|невозмож|удив|серьёзн|вау/.test(t)) return "surprise";
  if (/рад|супер|отличн|класс|замечательн|ура|приятно/.test(t)) return "smile";
  if (/подум|секунд|хм|позвольте/.test(t)) return "think";
  return "calm";
}

/** Текст ответа модели → реплика сегментами по предложениям (для липсинка). */
function fromLlm(text: string): Reply {
  const parts =
    text.match(/[^.!?…]+[.!?…]+[»")]*|[^.!?…]+/g)?.map((t) => t.trim()).filter(Boolean) ?? [text];
  const segments = parts.slice(0, 8).map((t) => s(t, moodOf(t)));
  if (!segments.length) return { segments: [s(text, "calm")] };
  return { segments, after: segments[segments.length - 1].mood ?? "calm" };
}

/** Запрос к нашей модели через бот (server/webapi.py). null → отвечаем по правилам. */
async function askLlm(
  text: string,
  history: Turn[],
  agentName: string,
  verbosity: Verbosity,
): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  try {
    const res = await fetch(`${API_BASE}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        messages: [
          ...history.map((t) => ({ role: t.role === "agent" ? "assistant" : "user", content: t.text })),
          { role: "user", content: text },
        ],
        name: agentName,
        verbosity,
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { reply?: string };
    const reply = (data.reply ?? "").trim();
    return reply || null;
  } catch (error) {
    console.warn("Модель недоступна, отвечу по заготовкам:", error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function arithmetic(q: string): Reply | null {
  const m = q.replace(/,/g, ".").match(/(-?\d+(?:\.\d+)?)\s*(\+|-|\*|x|х|×|\/|:|плюс|минус|умножить на|разделить на)\s*(-?\d+(?:\.\d+)?)/i);
  if (!m) return null;
  const [a, b] = [Number(m[1]), Number(m[3])];
  const op = m[2].toLowerCase();
  if (/^(\/|:|разделить на)$/.test(op) && b === 0) return { segments: [s("На ноль делить нельзя.", "surprise"), s("Даже если очень хочется.", "smile")] };
  const r = /\+|плюс/.test(op) ? a + b : /-|минус/.test(op) ? a - b : /\/|:|разделить/.test(op) ? a / b : a * b;
  return { segments: [s(`Получается ${String(Number(r.toFixed(4))).replace(".", ",")}.`, "calm")] };
}

const RULES: [RegExp, () => Reply][] = [
  [/улыбн|улыбк/, () => ({ segments: [s("С удовольствием.", "smile")], after: "smile" })],
  [/удив(и|л)/, () => ({ segments: [s("Ого! Правда?", "surprise")], after: "surprise" })],
  [/погрусти|посочувств|пожалей/, () => ({ segments: [s("Мне жаль, что так вышло.", "concern"), s("Я рядом, если захочется выговориться.", "concern")], after: "concern" })],
  [/задумай|подумай/, () => ({ segments: [s("Хм… дайте мне секунду.", "think")], after: "think" })],
  [/серь[её]зн/, () => ({ segments: [s("Хорошо. Говорю серьёзно.", "serious")], after: "serious" })],
  [/моргн/, () => ({ segments: [s("Моргаю сама, каждые несколько секунд. Присмотритесь.", "smile")] })],
  [
    /что (ты )?умеешь|что (ты )?можешь|помощь|возможност/,
    () => ({
      segments: [
        s("Я слушаю голос и отвечаю вслух.", "smile"),
        s("Губы двигаются по звукам фразы, а лицо меняется вместе со смыслом.", "calm"),
        s("Попросите меня улыбнуться, удивиться или задуматься.", "surprise"),
      ],
      after: "smile",
    }),
  ],
  [
    /котор(ый|ого) час|сколько( сейчас)? времени|время/,
    () => {
      const t = new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
      return { segments: [s(`Сейчас ${t}.`, "calm")] };
    },
  ],
  [
    /какое (сегодня )?число|какой (сегодня )?день|дата|сегодня за день/,
    () => {
      const d = new Date().toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long" });
      return { segments: [s(`Сегодня ${d}.`, "smile")] };
    },
  ],
  [/как (у тебя )?(дела|ты)|как настроение/, () => ({ segments: [s("Хорошо, спасибо!", "smile"), s("А как проходит ваш день?", "listen")], after: "listen" })],
  [/спасибо|благодар/, () => ({ segments: [s(pick(["Пожалуйста!", "Всегда рада помочь."]), "smile")], after: "smile" })],
  [/^(привет|здравств|добр(ый|ое|ой)|хай|салют)|привет/, () => ({ segments: [s("Здравствуйте!", "smile"), s("О чём поговорим?", "listen")], after: "listen" })],
  [/пока|до свидания|увидимся/, () => ({ segments: [s("До встречи!", "smile"), s("Я буду здесь, в чате.", "smile")], after: "smile" })],
  [/груст|плохо|устал|тяжело|болит|одинок/, () => ({ segments: [s("Сочувствую. Это правда непросто.", "concern"), s("Расскажите, что случилось?", "listen")], after: "concern" })],
  [/ура|получилось|отлично|супер|класс|здорово/, () => ({ segments: [s("Вот это новость!", "surprise"), s("Очень за вас рада.", "smile")], after: "smile" })],
  [
    /шутк|анекдот|рассмеши/,
    () => ({
      segments: [s("Программист лёг спать и поставил рядом два стакана.", "calm"), s("Один с водой, если захочет пить.", "think"), s("Второй пустой, если не захочет.", "smile")],
      after: "smile",
    }),
  ],
];

/**
 * Единственная точка подключения «мозга».
 * Замените тело на запрос к своей модели и верните фразы с эмоциями.
 */
export async function getReply(text: string, history: Turn[], agentName: string, verbosity: Verbosity = "detailed"): Promise<Reply> {
  const llm = await askLlm(text, history, agentName, verbosity);
  if (llm) return fromLlm(llm);

  await new Promise((r) => setTimeout(r, 750 + Math.random() * 450));
  const q = text.toLowerCase().trim();
  if (/как тебя зовут|тво[её] имя|кто ты/.test(q)) {
    return fit({ segments: [s(`Меня зовут ${agentName}.`, "smile"), s("Я голос и лицо вашего чата.", "calm")], after: "smile" }, verbosity);
  }
  const calc = arithmetic(q);
  if (calc) return fit(calc, verbosity);
  const rule = RULES.find(([re]) => re.test(q));
  if (rule) return fit(rule[1](), verbosity);
  return fit(
    {
      segments: [s("Я вас услышала, но пока отвечаю только по заготовкам.", "concern"), s("Подключите ко мне языковую модель, и я смогу говорить на любую тему.", "smile")],
    },
    verbosity,
  );
}
