"""Вшивает панель управления голосом в страницу клиента Pipecat.

Клиент Pipecat — готовый бандл в ``pipecat_ai_prebuilt``, свои файлы мы в
``site-packages`` не трогаем: HTML отдаём сами (маршруты ``/client`` и
``/client/``, зарегистрированные до mount статики), достраивая CSS и JS из
``ui/``, а состояние хранит ``voice_config``.
"""

from __future__ import annotations

from pathlib import Path

from fastapi import FastAPI, Request
from starlette.responses import FileResponse, Response

import voice_config

UI_DIR = Path(__file__).parent / "ui"
PORTRAIT = Path(__file__).parent / "static" / "anya.png"
MARKER = b"data-anya-ui"


def _index_path() -> Path | None:
    """index.html предбанда клиента (ищем в pipecat_ai_prebuilt)."""
    try:
        import pipecat_ai_prebuilt.frontend as frontend

        root = Path(frontend.__file__).resolve().parent
    except Exception:  # noqa: BLE001 - предбенд может отсутствовать
        return None
    for candidate in (root / "client" / "dist" / "index.html", root / "dist" / "index.html"):
        if candidate.exists():
            return candidate
    return None


def install(app: FastAPI) -> None:
    """Регистрирует маршруты и middleware; вызывать до ``main()``."""

    def injection() -> bytes:
        # Читаем на каждый запрос: правки ui/* подхватываются без рестарта бота.
        css = (UI_DIR / "panel.css").read_text(encoding="utf-8")
        js = (UI_DIR / "panel.js").read_text(encoding="utf-8")
        return (
            f'<style data-anya-ui>{css}</style>'
            f'<script type="module" data-anya-ui>{js}</script>'
        ).encode()

    def render(body: bytes) -> bytes:
        if MARKER in body or b"</body>" not in body:
            return body
        return body.replace(b"</body>", injection() + b"</body>", 1)

    index = _index_path()

    if index:

        @app.get("/client", include_in_schema=False)
        @app.get("/client/", include_in_schema=False)
        async def client_index():
            # Своя отдача index.html: у бандла ETag не меняется от нашей вставки,
            # из-за чего браузер мог держать устаревшую панель.
            return Response(
                content=render(index.read_bytes()),
                media_type="text/html",
                headers={"cache-control": "no-store"},
            )

    @app.middleware("http")
    async def inject_panel(request: Request, call_next):
        response = await call_next(request)
        content_type = response.headers.get("content-type") or ""
        if not content_type.startswith("text/html") or response.status_code == 304:
            return response
        body = render(b"".join([chunk async for chunk in response.body_iterator]))
        headers = {
            key: value
            for key, value in response.headers.items()
            if key.lower()
            not in ("content-length", "transfer-encoding", "etag", "last-modified")
        }
        headers["cache-control"] = "no-store"
        return Response(
            content=body,
            status_code=response.status_code,
            headers=headers,
            media_type=response.media_type,
        )

    @app.get("/anya.png", include_in_schema=False)
    async def anya_portrait():
        return FileResponse(PORTRAIT, media_type="image/png")

    @app.get("/api/voice-config", include_in_schema=False)
    async def get_voice_config():
        return voice_config.load_config()

    @app.post("/api/voice-config", include_in_schema=False)
    async def set_voice_config(request: Request):
        try:
            patch = await request.json()
        except ValueError:
            patch = {}
        return voice_config.save_config(patch)
