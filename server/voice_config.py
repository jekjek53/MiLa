"""Переключаемая конфигурация голоса: TTS-провайдер и объём ответов.

Значения хранятся в ``voice_config.json`` рядом с этим файлом и читаются
в ``run_bot`` при старте сессии — то есть применяются при (пере)подключении
клиента. Панель управления вшивается в страницу клиента через ``client_ui``.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

from loguru import logger

CONFIG_PATH = Path(__file__).with_name("voice_config.json")

PROVIDERS = ("yandex", "cloud", "local")
VERBOSITIES = ("short", "detailed")

_PROVIDER_LABELS = {
    "yandex": "Яндекс SpeechKit",
    "cloud": "ElevenLabs",
    "local": "Supertonic (офлайн)",
}

_IDENTITY = """Ты — Аня, цифровая девушка-компаньон. Тебе 24 года, ты умная, с иронией,
не боишься подшутить, но заботливая."""

_SHARED_RULES = """2. Используй разговорный русский, можешь мягко материться.
3. Если собеседник жалуется — сначала эмпатия или шутка, потом совет.
4. Никогда не начинай с «Как ИИ-модель...» или «Я языковая модель».
5. Если не знаешь — скажи честно, не выдумывай.
6. Красные линии: не обсуждай политику, не давай финансовых советов,
   не флиртуй пошло.
7. Речь будет озвучена голосом: без эмодзи, без списков и markdown,
   только живая простая речь."""

_ANSWER_RULES = {
    "short": "1. Отвечай коротко (1–3 предложения), как в живом разговоре.",
    "detailed": (
        "1. Отвечай развёрнуто — 5–8 предложений, раскрывай мысль до конца: "
        "приводи примеры, поясняй ход рассуждения, не бойся отвлечься на "
        "интересную деталь. Но по-прежнему звучь как живой человек, а не как "
        "инструкция."
    ),
}


def system_prompt(verbosity: str) -> str:
    """Полный системный промпт для выбранной объёма ответов."""
    rule = _ANSWER_RULES[verbosity if verbosity in _ANSWER_RULES else "short"]
    return f"{_IDENTITY}\n\nПРАВИЛА:\n{rule}\n{_SHARED_RULES}"


def _defaults() -> dict:
    provider = (os.getenv("TTS_PROVIDER") or "cloud").lower()
    if provider not in PROVIDERS:
        provider = "cloud"
    return {"tts_provider": provider, "verbosity": "short"}


def load_config() -> dict:
    """Конфигурация сессии: файл поверх значений из окружения."""
    config = _defaults()
    try:
        saved = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        saved = {}
    if not isinstance(saved, dict):
        saved = {}
    if saved.get("tts_provider") in PROVIDERS:
        config["tts_provider"] = saved["tts_provider"]
    if saved.get("verbosity") in VERBOSITIES:
        config["verbosity"] = saved["verbosity"]
    return config


def save_config(patch: dict) -> dict:
    """Частичное обновление конфигурации; неизвестные ключи игнорируются."""
    config = load_config()
    if not isinstance(patch, dict):
        return config
    if patch.get("tts_provider") in PROVIDERS:
        config["tts_provider"] = patch["tts_provider"]
    if patch.get("verbosity") in VERBOSITIES:
        config["verbosity"] = patch["verbosity"]
    CONFIG_PATH.write_text(
        json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    logger.info(
        f"Voice config saved: {config['tts_provider']} "
        f"({_PROVIDER_LABELS.get(config['tts_provider'], '?')}), "
        f"verbosity={config['verbosity']}"
    )
    return config
