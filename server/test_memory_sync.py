"""Инвариант долговременной памяти: один ход — ровно две новые строки.

Регресс на ветку компактации. ``_compact_memory`` удаляет старые строки из
``messages``, а прежний ``_conversation`` сравнивал их количество с индексом в
клиентской истории (``incoming[stored:]``). После первой же компактации счётчики
расходились, и сервер начинал записывать уже сохранённые реплики заново — до 28
строк на один ход вместо двух, с переустановкой ``ts`` у старых записей.

Pipecat и сеть не нужны: ``webapi._llm`` подменён, ключи не читаются.
"""

from __future__ import annotations

import asyncio
import itertools
from types import SimpleNamespace

import pytest

import memory
import webapi

GREETING = "Здравствуйте! Я Мила."


@pytest.fixture
def harness(monkeypatch, tmp_path):
    """Изолированная БД, заглушка LLM, счётчик записей и ручной дренаж фона."""
    monkeypatch.setattr(memory, "DB_PATH", tmp_path / "memory.db")

    writes: list[tuple[str, str]] = []
    real_add = memory.add

    def add(role: str, text: str) -> None:
        real_add(role, text)
        writes.append((role, text))

    monkeypatch.setattr(memory, "add", add)

    prompts: list[list[dict]] = []
    counter = itertools.count(1)

    async def llm(system: str, messages: list[dict]) -> str:
        prompts.append(messages)
        return f"ответ{next(counter)}"

    monkeypatch.setattr(webapi, "_llm", llm)

    pending: list = []
    monkeypatch.setattr(webapi, "_spawn", pending.append)

    async def flush() -> None:
        while pending:
            await pending.pop(0)

    return SimpleNamespace(writes=writes, prompts=prompts, flush=flush)


def play(harness, turns: int, *, compact_each_turn: bool = False) -> list[dict]:
    """Прогон диалога: клиент каждый раз шлёт всю историю, как brain.ts."""

    async def run() -> list[dict]:
        history = [{"role": "assistant", "content": GREETING}]
        log: list[dict] = []
        for i in range(turns):
            before = len(harness.writes)
            history.append({"role": "user", "content": f"вопрос{i}"})
            conversation, fresh = webapi._conversation(history)
            reply = await webapi._chat(conversation, None, "detailed")
            webapi._remember(fresh, reply)
            history.append({"role": "assistant", "content": reply})
            await harness.flush()
            if compact_each_turn:
                await webapi._compact_memory()
            log.append(
                {
                    "fresh": len(fresh),
                    "written": len(harness.writes) - before,
                    "rows": memory.count_messages(),
                    "context": [m["content"] for m in conversation],
                }
            )
        return log

    return asyncio.run(run())


def all_rows() -> list[tuple[str, str]]:
    return memory.recent(memory.HARD_MESSAGES_CAP)


def test_first_turn_seeds_only_the_visible_greeting(harness):
    """Холодный старт: плюс приветствие, реплика и ответ — 3 строки, не 20."""
    log = play(harness, 1)
    assert log[0]["written"] == 3
    assert all_rows() == [
        ("assistant", GREETING),
        ("user", "вопрос0"),
        ("assistant", "ответ1"),
    ]


def test_each_turn_writes_exactly_two_rows_without_compaction(harness, monkeypatch):
    monkeypatch.setattr(memory, "COMPACT_AT", 10**6)  # только поведение _conversation
    log = play(harness, 24)
    assert [row["written"] for row in log] == [3] + [2] * 23
    assert log[-1]["rows"] == 3 + 2 * 23


def test_each_turn_writes_exactly_two_rows_with_compaction(harness):
    """Главный регресс: компактация не должна превращать ход в 28 записей."""
    log = play(harness, 30, compact_each_turn=True)
    assert [row["written"] for row in log] == [3] + [2] * 29
    for row in log:
        assert row["rows"] <= memory.KEEP_VERBATIM + 4


def test_compaction_trigger_fires_and_invariant_holds(harness):
    """Как в проде: компактацию запускает сам _remember по достижении COMPACT_AT."""
    log = play(harness, 40)
    assert memory.get_summary(), "компактация ни разу не сработала — прогон слишком короткий"
    assert [row["written"] for row in log] == [3] + [2] * 39
    # в проде компактация срабатывает раз в ~12 ходов, поэтому столбик
    # колеблется между KEEP_VERBATIM и порогом — но не перерастает его
    assert memory.KEEP_VERBATIM < log[-1]["rows"] <= memory.COMPACT_AT


def test_no_duplicate_rows_after_sixty_turns(harness):
    play(harness, 60, compact_each_turn=True)
    rows = all_rows()
    assert len(rows) == memory.count_messages()
    assert len(set(rows)) == len(rows), f"дубли в messages: {len(rows) - len(set(rows))}"


def test_prompt_keeps_recent_turns_after_compaction(harness):
    """Контекст не теряется: последние реплики пользователя остаются в промпте."""
    log = play(harness, 25, compact_each_turn=True)
    texts = log[-1]["context"]
    for i in range(20, 25):
        assert f"вопрос{i}" in texts, f"ход вопрос{i} выпал из контекста"
    assert texts[-1] == "вопрос24"


def test_reload_with_short_client_history(harness):
    """Клиент перезагрузился и шлёт пару сообщений — старые ходы не дублируются."""
    play(harness, 12)
    before = len(harness.writes)
    rows_before = memory.count_messages()

    async def run():
        short = [{"role": "assistant", "content": GREETING}, {"role": "user", "content": "привет ещё раз"}]
        conversation, fresh = webapi._conversation(short)
        reply = await webapi._chat(conversation, None, "detailed")
        webapi._remember(fresh, reply)
        await harness.flush()
        return len(fresh), len(conversation)

    fresh_len, prompt_len = asyncio.run(run())
    assert fresh_len == 1
    assert len(harness.writes) - before == 2
    assert memory.count_messages() == rows_before + 2
    assert prompt_len > 2, "после перезагрузки контекст должен остаться на сервере"


def test_cleared_memory_is_not_resurrected(harness):
    """После «Очистить память» история клиента не должна возвращаться в БД."""
    play(harness, 20)
    memory.clear()
    assert memory.count_messages() == 0

    async def run():
        history = [{"role": "assistant", "content": GREETING}]
        for i in range(20):
            history += [
                {"role": "user", "content": f"вопрос{i}"},
                {"role": "assistant", "content": f"ответ{i}"},
            ]
        history.append({"role": "user", "content": "новое начало"})
        conversation, fresh = webapi._conversation(history)
        reply = await webapi._chat(conversation, None, "detailed")
        webapi._remember(fresh, reply)
        await harness.flush()

    asyncio.run(run())
    rows = all_rows()
    assert len(rows) <= 3, f"после очистки восстановлено {len(rows)} строк"
    for i in range(19):
        assert ("user", f"вопрос{i}") not in rows, "старая переписка вернулась в память"
    assert ("user", "новое начало") in rows
