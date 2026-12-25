"""Долговременная память ассистента: SQLite рядом с ботом.

Слои (по мотивам MEMORY_AND_REPLIES.md, без отношений/сна/либидо):

* messages — дословная история; в промпт идёт хвост KEEP_VERBATIM,
  остальное сворачивается LLM-сводкой в summary;
* facts    — досье собеседника; извлекается фоновым проходом каждые
  FACTS_EVERY его сообщений (счётчик сдвигается ДО вызова);
* slights  — редкие грубые реплики собеседника (единственная «обида»);
* meta     — summary и счётчики.

Всё стирается одной кнопкой из настроек (POST /api/memory/clear).
"""

from __future__ import annotations

import re
import sqlite3
import threading
import time
from contextlib import closing
from pathlib import Path

DB_PATH = Path(__file__).with_name("memory.db")

KEEP_VERBATIM = 18  # сколько последних реплик идёт дословно
COMPACT_AT = 42  # после стольких записей сворачиваем старое в сводку
FACTS_EVERY = 6  # извлечение фактов каждые N сообщений собеседника
FACTS_CAP = 14  # хвост фактов в промпте и в базе
SLIGHTS_CAP = 10
HARD_MESSAGES_CAP = 2000

_SCHEMA = """
CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  ts REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS facts(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  ts REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS slights(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  ts REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS meta(
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
"""

# Грубость ловим только явно: мат и прямые оскорбления, ничего тонкого.
_RUDE_RE = re.compile(
    r"мудак|говн|идиот|дебил|урод|свин|пидор|пидар|хуй|хуя|пизд|бляд|заеб|"
    r"мразь|тварь|падл|душнил|тупой|тупая|тупи|уродищ",
    re.IGNORECASE,
)

_lock = threading.Lock()


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.executescript(_SCHEMA)
    return conn


def looks_rude(text: str) -> bool:
    return bool(_RUDE_RE.search(text))


def add(role: str, text: str) -> None:
    """Кладёт реплику; хард-кап длины режет самые старые записи."""
    with _lock, closing(_connect()) as conn, conn:
        conn.execute(
            "INSERT INTO messages(role, text, ts) VALUES (?,?,?)",
            (role, text, time.time()),
        )
        count = conn.execute("SELECT COUNT(*) FROM messages").fetchone()[0]
        if count > HARD_MESSAGES_CAP:
            conn.execute(
                "DELETE FROM messages WHERE id NOT IN "
                "(SELECT id FROM messages ORDER BY id DESC LIMIT ?)",
                (HARD_MESSAGES_CAP,),
            )


def recent(n: int) -> list[tuple[str, str]]:
    """Последние n реплик в хронологическом порядке."""
    with _lock, closing(_connect()) as conn:
        rows = conn.execute(
            "SELECT role, text FROM messages ORDER BY id DESC LIMIT ?", (n,)
        ).fetchall()
    return [(r["role"], r["text"]) for r in reversed(rows)]


def count_messages() -> int:
    with _lock, closing(_connect()) as conn:
        return conn.execute("SELECT COUNT(*) FROM messages").fetchone()[0]


def count_user_messages() -> int:
    with _lock, closing(_connect()) as conn:
        return conn.execute(
            "SELECT COUNT(*) FROM messages WHERE role='user'"
        ).fetchone()[0]


def old_messages() -> list[tuple[int, str, str]]:
    """Всё до хвоста KEEP_VERBATIM: (id, role, text) по возрастанию."""
    with _lock, closing(_connect()) as conn:
        rows = conn.execute(
            "SELECT id, role, text FROM messages ORDER BY id DESC LIMIT -1 OFFSET ?",
            (KEEP_VERBATIM,),
        ).fetchall()
    return [(r["id"], r["role"], r["text"]) for r in reversed(rows)]


def delete_through(last_id: int) -> None:
    with _lock, closing(_connect()) as conn, conn:
        conn.execute("DELETE FROM messages WHERE id <= ?", (last_id,))


def get_summary() -> str:
    return _get_meta("summary")


def set_summary(text: str) -> None:
    _set_meta("summary", text)


def _get_meta(key: str) -> str:
    with _lock, closing(_connect()) as conn:
        row = conn.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
    return row["value"] if row else ""


def _set_meta(key: str, value: str) -> None:
    with _lock, closing(_connect()) as conn, conn:
        conn.execute(
            "INSERT INTO meta(key, value) VALUES(?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, value),
        )


def meta_int(key: str) -> int:
    try:
        return int(_get_meta(key) or "0")
    except ValueError:
        return 0


def set_meta_int(key: str, value: int) -> None:
    _set_meta(key, str(value))


def facts() -> list[str]:
    with _lock, closing(_connect()) as conn:
        rows = conn.execute(
            "SELECT text FROM facts ORDER BY id DESC LIMIT ?", (FACTS_CAP,)
        ).fetchall()
    return [r["text"] for r in reversed(rows)]


def add_facts(items: list[str]) -> int:
    """Дедуп подстрокой (двусторонний), кап — хвост FACTS_CAP. Возвращает число новых."""
    added = 0
    with _lock, closing(_connect()) as conn, conn:
        existing = [r["text"].lower() for r in conn.execute("SELECT text FROM facts")]
        for raw in items:
            text = raw.strip()
            if not 4 <= len(text) <= 140 or "<" in text or ">" in text:
                continue
            low = text.lower()
            if any(low == e or low in e or e in low for e in existing):
                continue
            conn.execute("INSERT INTO facts(text, ts) VALUES (?, ?)", (text, time.time()))
            existing.append(low)
            added += 1
        count = conn.execute("SELECT COUNT(*) FROM facts").fetchone()[0]
        if count > FACTS_CAP:
            conn.execute(
                "DELETE FROM facts WHERE id NOT IN "
                "(SELECT id FROM facts ORDER BY id DESC LIMIT ?)",
                (FACTS_CAP,),
            )
    return added


def slights() -> list[str]:
    with _lock, closing(_connect()) as conn:
        rows = conn.execute(
            "SELECT text FROM slights ORDER BY id DESC LIMIT ?", (SLIGHTS_CAP,)
        ).fetchall()
    return [r["text"] for r in reversed(rows)]


def add_slight(text: str) -> None:
    """Одна грубая реплика = одна запись; дедуп и кап SLIGHTS_CAP."""
    cleaned = " ".join(text.split())[:180]
    if not cleaned:
        return
    low = cleaned.casefold()
    with _lock, closing(_connect()) as conn, conn:
        # SQLite lower() не знает кириллицу — сравниваем в Python.
        existing = {r["text"].casefold() for r in conn.execute("SELECT text FROM slights")}
        if low in existing:
            return
        conn.execute("INSERT INTO slights(text, ts) VALUES (?, ?)", (cleaned, time.time()))
        count = conn.execute("SELECT COUNT(*) FROM slights").fetchone()[0]
        if count > SLIGHTS_CAP:
            conn.execute(
                "DELETE FROM slights WHERE id NOT IN "
                "(SELECT id FROM slights ORDER BY id DESC LIMIT ?)",
                (SLIGHTS_CAP,),
            )


def stats() -> dict[str, int]:
    with _lock, closing(_connect()) as conn:
        messages = conn.execute("SELECT COUNT(*) FROM messages").fetchone()[0]
        fact_count = conn.execute("SELECT COUNT(*) FROM facts").fetchone()[0]
        slight_count = conn.execute("SELECT COUNT(*) FROM slights").fetchone()[0]
        row = conn.execute("SELECT value FROM meta WHERE key='summary'").fetchone()
    return {
        "messages": messages,
        "facts": fact_count,
        "slights": slight_count,
        "summary_chars": len(row["value"]) if row else 0,
    }


def clear() -> dict[str, int]:
    """Полный сброс: история, факты, обиды, сводка, счётчики."""
    with _lock, closing(_connect()) as conn, conn:
        conn.execute("DELETE FROM messages")
        conn.execute("DELETE FROM facts")
        conn.execute("DELETE FROM slights")
        conn.execute("DELETE FROM meta")
    return {"messages": 0, "facts": 0, "slights": 0, "summary_chars": 0}