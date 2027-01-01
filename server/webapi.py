"""HTTP-API для веб-фронта (клиент MiLa на vite dev-сервере).

Роуты навешиваются на FastAPI-приложение из ``app.py``:

    POST /api/chat  — ответ языковой модели (СпрутДок, deepseek-v4-flash)
    POST /api/tts   — синтез речи, провайдер из тела запроса
                      (supertonic | yandex | elevenlabs), отдаёт аудио-байты
    GET  /api/health — проверка, что сервис поднят
    GET  /api/memory — статистика долговременной памяти
    POST /api/memory/clear — полный сброс памяти (нужен confirm: true)

Долговременная память (server/memory.py, SQLite): в системный промпт
добавляются сводка прошлого, факты о собеседнике и его грубые реплики;
история держится дословно хвостом, старое сворачивается фоновой задачей.

CORS открыт для локальной разработки: фронт ходит с другого порта.
"""

from __future__ import annotations

import asyncio
import io
import os
import wave
from typing import Any

import httpx
from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from loguru import logger

import memory
import voice_config

SPRUTDOCK_BASE_URL = os.getenv("SPRUTDOCK_BASE_URL") or "https://sprutdock.ru/v1"
SPRUTDOCK_MODEL = os.getenv("SPRUTDOCK_MODEL") or "deepseek/deepseek-v4-flash"
LLM_TIMEOUT = httpx.Timeout(60.0, connect=10.0)

# Supertonic держим один на процесс: модель (99M ONNX) грузится ~2 с,
# каждый запрос создавать заново — слишком дорого.
_supertonic: Any = None
_supertonic_voice: str | None = None
_supertonic_lock = asyncio.Lock()


def _supertonic_instance(voice: str):
    global _supertonic, _supertonic_voice
    if _supertonic is None or _supertonic_voice != voice:
        from supertonic import TTS

        logger.info(f"Loading Supertonic model (voice={voice})...")
        _supertonic = TTS(model="supertonic-3", auto_download=True)
        _supertonic_voice = voice
        logger.info(f"Supertonic ready: sample_rate={_supertonic.sample_rate}")
    return _supertonic


def _wav_bytes(pcm: bytes, sample_rate: int) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(sample_rate)
        wav.writeframes(pcm)
    return buffer.getvalue()


async def _tts_supertonic(text: str) -> tuple[bytes, str]:
    import numpy as np

    voice = os.getenv("SUPERTONIC_VOICE") or "F2"
    async with _supertonic_lock:
        tts = await asyncio.to_thread(_supertonic_instance, voice)
        style = await asyncio.to_thread(tts.get_voice_style, voice)
        wav, _duration = await asyncio.to_thread(
            tts.synthesize, text, voice_style=style, lang="ru"
        )
    audio = np.asarray(wav, dtype=np.float32).reshape(-1)
    pcm = (np.clip(audio, -1.0, 1.0) * 32767.0).astype(np.int16).tobytes()
    return _wav_bytes(pcm, int(tts.sample_rate)), "audio/wav"


async def _tts_yandex(text: str) -> tuple[bytes, str]:
    api_key = os.getenv("YANDEX_API_KEY") or ""
    if not api_key:
        raise RuntimeError("YANDEX_API_KEY не задан")
    voice = os.getenv("YANDEX_VOICE") or "alena"
    async with httpx.AsyncClient(timeout=LLM_TIMEOUT) as client:
        response = await client.post(
            "https://tts.api.cloud.yandex.net/speech/v1/tts:synthesize",
            headers={"Authorization": f"API-Key {api_key}"},
            data={"text": text, "lang": "ru-RU", "voice": voice, "format": "mp3"},
        )
    if response.status_code != 200:
        raise RuntimeError(f"Yandex {response.status_code}: {response.text[:300]}")
    return response.content, "audio/mpeg"


async def _tts_elevenlabs(text: str) -> tuple[bytes, str]:
    key = os.getenv("SPRUTDOCK_API_KEY")
    if not key:
        raise RuntimeError("SPRUTDOCK_API_KEY не задан")
    payload = {
        "model": os.getenv("TTS_MODEL") or "elevenlabs/eleven-flash-v2.5",
        "voice": os.getenv("TTS_VOICE") or "lily",
        "input": text,
        "response_format": "mp3",
    }
    # Сегменты ответа уходят к TTS вспышкой, и провайдер отвечает 429.
    # Один короткий повтор дешевле, чем молчаливый откат на браузерный голос:
    # сменившийся посреди фразы голос слышно, а границы слов в нём теряются.
    async with httpx.AsyncClient(timeout=LLM_TIMEOUT) as client:
        for attempt in range(2):
            response = await client.post(
                f"{SPRUTDOCK_BASE_URL}/audio/speech",
                headers={"Authorization": f"Bearer {key}"},
                json=payload,
            )
            if response.status_code != 429:
                break
            logger.warning(f"ElevenLabs 429, повтор через 1 с (попытка {attempt + 1})")
            await asyncio.sleep(1.0)
    if response.status_code != 200:
        raise RuntimeError(f"ElevenLabs {response.status_code}: {response.text[:300]}")
    return response.content, "audio/mpeg"


TTS_BACKENDS = {
    "supertonic": _tts_supertonic,
    "yandex": _tts_yandex,
    "elevenlabs": _tts_elevenlabs,
}

# Имена из старой панели настроек (local|yandex|cloud) и из клиента
# (supertonic|yandex|elevenlabs) — один и тот же выбор. Держим оба: облако
# платное, офлайн-голос бесплатный, и дефолт должен оставаться бесплатным.
_PROVIDER_ALIASES = {"local": "supertonic", "cloud": "elevenlabs"}


def _resolve_provider(requested: object) -> str:
    """Провайдер озвучки: запрос клиента -> TTS_PROVIDER из .env -> Supertonic."""
    value = str(requested or "").strip().lower()
    if not value:
        value = (os.getenv("TTS_PROVIDER") or "").strip().lower()
    return _PROVIDER_ALIASES.get(value, value) or "supertonic"


async def _llm(system: str, messages: list[dict]) -> str:
    key = os.getenv("SPRUTDOCK_API_KEY")
    if not key:
        raise RuntimeError("SPRUTDOCK_API_KEY не задан")
    payload = {
        "model": SPRUTDOCK_MODEL,
        "messages": [{"role": "system", "content": system}, *messages],
        "temperature": 0.8,
        # deepseek-v4-flash reasoning-модель; без флага думает до первого токена
        "enable_thinking": False,
    }
    async with httpx.AsyncClient(timeout=LLM_TIMEOUT) as client:
        response = await client.post(
            f"{SPRUTDOCK_BASE_URL}/chat/completions",
            headers={"Authorization": f"Bearer {key}"},
            json=payload,
        )
    if response.status_code != 200:
        raise RuntimeError(f"LLM {response.status_code}: {response.text[:300]}")
    data = response.json()
    return (data["choices"][0]["message"]["content"] or "").strip()


def _memory_block() -> str:
    """Блок «ПАМЯТЬ» для системного промпта; пусто — если память пуста."""
    summary = memory.get_summary()
    facts = memory.facts()
    slights = memory.slights()
    if not (summary or facts or slights):
        return ""
    lines = ["ПАМЯТЬ ПРЕДЫДУЩИХ РАЗГОВОРОВ:"]
    if summary:
        lines.append(f"- Ранее вы уже говорили: {summary}")
    if facts:
        lines.append("- Факты о собеседнике: " + "; ".join(facts))
    if slights:
        lines.append(
            "- Однажды собеседник обратился грубо: "
            + "; ".join(slights)
            + ". Не смягчайся из-за этого, но и не напоминай без повода."
        )
    return "\n".join(lines)


async def _chat(messages: list[dict], name: str | None, verbosity: str) -> str:
    # имя персонажа уходит в саму роль, а не отдельной строкой «тебя зовут X»:
    # voice_config чистит его до одной короткой строки (webapi получает его из сети)
    system = voice_config.system_prompt(verbosity, name)
    block = _memory_block()
    if block:
        system = f"{system}\n\n{block}"
    return await _llm(system, messages)


async def _extract_facts() -> None:
    """Фоновый проход: выписать факты о собеседнике из свежего диалога."""
    dialog = "\n".join(f"{role}: {text}" for role, text in memory.recent(14))
    if not dialog:
        return
    system = (
        "Выпиши факты о собеседнике из диалога. По одной строке на факт, "
        "без нумерации и маркеров, максимум 6 строк, до 80 символов каждая. "
        "Только то, что прямо сказано. Если фактов нет — верни пусто."
    )
    try:
        text = await _llm(system, [{"role": "user", "content": dialog}])
    except Exception as exc:  # noqa: BLE001 - фоновая задача не должна ронять ответ
        logger.error(f"memory: извлечение фактов не удалось: {exc}")
        return
    items = [line.strip(" -•\t") for line in text.splitlines()]
    added = memory.add_facts([item for item in items if item])
    if added:
        logger.info(f"memory: +{added} фактов")


async def _compact_memory() -> None:
    """Сворачивает старую часть истории в сводку, оставляя хвост дословно."""
    old = memory.old_messages()
    if not old:
        return
    dialog = "\n".join(f"{role}: {text}" for _, role, text in old)
    previous = memory.get_summary()
    system = (
        "Сложи вместе прошлую сводку и новые реплики диалога. Выдай обновлённую "
        "сводку на русском: кто собеседник, о чём говорили, о чём договорились. "
        "Только факты, до 1200 символов, без маркеров и списков."
    )
    prompt = f"Прошлая сводка:\n{previous or '—'}\n\nНовые реплики:\n{dialog}"
    try:
        text = await _llm(system, [{"role": "user", "content": prompt}])
    except Exception as exc:  # noqa: BLE001
        logger.error(f"memory: компактация не удалась: {exc}")
        return
    if not text:
        return
    memory.set_summary(text)
    memory.delete_through(old[-1][0])
    logger.info(f"memory: свёрнуто {len(old)} реплик в сводку")


def _spawn(coro) -> None:  # noqa: ANN001 - корутина фоновой задачи
    """Запускает фоновую задачу, не давая ей собраться сборщиком мусора."""
    task = asyncio.ensure_future(coro)
    _BACKGROUND.add(task)
    task.add_done_callback(_BACKGROUND.discard)


_BACKGROUND: set[asyncio.Future] = set()


def _conversation(incoming: list[dict]) -> tuple[list[dict], list[dict]]:
    """Диалог для модели и что сохранить после ответа.

    Источник истины — память сервера: в модель уходит её хвост плюс свежая
    реплика клиента, и ровно эта реплика возвращается второй частью кортежа.

    Число строк в ``messages`` больше не сравнивается с индексом в клиентской
    истории. ``_compact_memory`` удаляет старые строки, поэтому «сколько строк
    сохранено» и «сколько реплик уже учтено» — разные величины: после первой же
    компактации старая ветка брала ``incoming[stored:]`` и записывала заново
    половину диалога (28 строк на один ход вместо двух), переписывая ``ts`` у
    уже сохранённых реплик.

    Когда памяти нет (первый запуск или сброс кнопкой), из истории клиента
    берётся не больше одной последней реплики агента — то приветствие, которое
    он уже показал в чате. Остальное не восстанавливается: после «Очистить
    память» пустой контекст и есть ожидаемый результат.
    """
    tail = [
        {"role": role, "content": text}
        for role, text in memory.recent(memory.KEEP_VERBATIM)
    ]
    last = incoming[-1]
    if tail:
        return [*tail, last], [last]
    previous = incoming[-2] if len(incoming) > 1 else None
    if previous is not None and previous["role"] == "assistant":
        return [previous, last], [previous, last]
    return [last], [last]


def _remember(incoming: list[dict], reply: str) -> None:
    """Пишет новые реплики в память, ловит грубость и запускает фоновые задачи."""
    for message in incoming:
        memory.add(message["role"], message["content"])
    memory.add("assistant", reply)

    last_user = next(
        (m["content"] for m in reversed(incoming) if m["role"] == "user"), ""
    )
    if last_user and memory.looks_rude(last_user):
        memory.add_slight(last_user)

    seen = memory.meta_int("facts_seen")
    if memory.count_user_messages() - seen >= memory.FACTS_EVERY:
        memory.set_meta_int("facts_seen", memory.count_user_messages())
        _spawn(_extract_facts())
    if memory.count_messages() > memory.COMPACT_AT:
        _spawn(_compact_memory())


def install(app: FastAPI) -> None:
    """Регистрирует роуты и CORS; вызывать до ``main()``."""
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.get("/api/health", include_in_schema=False)
    async def health():
        return {"ok": True, "model": SPRUTDOCK_MODEL}

    @app.post("/api/chat", include_in_schema=False)
    async def chat(request: Request):
        try:
            body = await request.json()
        except ValueError:
            body = {}
        incoming = [
            {"role": m.get("role"), "content": m.get("content")}
            for m in body.get("messages", [])
            if m.get("role") in ("user", "assistant") and m.get("content")
        ]
        if not incoming:
            return Response(content="empty messages", status_code=400)
        # ловим петлю на стороне сервера: повторяющиеся user-реплики в логе —
        # значит клиент шлёт одно и то же (STT/эхо/фазы), а не новый ход
        last_user = next(
            (m["content"] for m in reversed(incoming) if m["role"] == "user"), ""
        )
        logger.info(f"chat <- {last_user[:80]!r} (history {len(incoming)})")
        verbosity = body.get("verbosity") if body.get("verbosity") in (
            "short",
            "detailed",
        ) else "short"
        conversation, fresh = _conversation(incoming)
        try:
            reply = await _chat(conversation, body.get("name"), verbosity)
        except Exception as exc:  # noqa: BLE001 - отдаём текст ошибки фронту
            logger.error(f"/api/chat failed: {exc}")
            return Response(content=str(exc), status_code=502)
        _remember(fresh, reply)
        return {"reply": reply}

    @app.get("/api/memory", include_in_schema=False)
    async def memory_stats():
        return {**memory.stats(), "fact_list": memory.facts()}

    @app.post("/api/memory/clear", include_in_schema=False)
    async def memory_clear(request: Request):
        try:
            body = await request.json()
        except ValueError:
            body = {}
        if not isinstance(body, dict) or body.get("confirm") is not True:
            return Response(content="confirmation required", status_code=400)
        logger.info("memory: полный сброс по запросу клиента")
        return memory.clear()

    @app.post("/api/tts", include_in_schema=False)
    async def tts(request: Request):
        try:
            body = await request.json()
        except ValueError:
            body = {}
        text = (body.get("text") or "").strip()
        if not text:
            return Response(content="empty text", status_code=400)
        provider = _resolve_provider(body.get("provider") if isinstance(body, dict) else None)
        backend = TTS_BACKENDS.get(provider)
        if backend is None:
            return Response(content=f"unknown provider {provider}", status_code=400)
        try:
            audio, media_type = await backend(text)
        except Exception as exc:  # noqa: BLE001
            logger.error(f"/api/tts ({provider}) failed: {exc}")
            return Response(content=str(exc), status_code=502)
        return Response(
            content=audio,
            media_type=media_type,
            headers={"cache-control": "no-store"},
        )
