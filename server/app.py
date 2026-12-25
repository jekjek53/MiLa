#
# Copyright (c) 2024–2025
#
# SPDX-License-Identifier: BSD 2-Clause License
#

"""HTTP-сервер MiLa: память, LLM и TTS за одним FastAPI-приложением.

Роуты объявлены в ``webapi``: ``/api/chat``, ``/api/tts``, ``/api/memory``,
``/api/memory/clear``, ``/api/health``. Файл здесь только для того, чтобы
существовало что запускать: приложение собирается, конфигурация подхватывается
из ``.env`` до импорта ``webapi`` (там переменные читаются на уровне модуля).

Запуск::

    uv run uvicorn app:app --host 0.0.0.0 --port 7860
    # или
    uv run app.py
"""

from __future__ import annotations

import os

from dotenv import load_dotenv

# до импорта webapi: SPRUTDOCK_* читаются при загрузке модуля
load_dotenv(override=True)

from fastapi import FastAPI  # noqa: E402

import webapi  # noqa: E402

app = FastAPI(title="MiLa", docs_url="/api/docs", openapi_url="/api/openapi.json")
webapi.install(app)


def main() -> None:
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=int(os.getenv("PORT") or 7860))  # noqa: S104


if __name__ == "__main__":
    main()
