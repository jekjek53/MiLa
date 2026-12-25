"""Контракт выбора провайдера озвучки.

Бесплатные пути — офлайн Supertonic и браузерный speechSynthesis — дефолт
продукта; облачный ElevenLabs включается только явным выбором. После удаления
панели каскада имя провайдера может прийти либо из клиента
(supertonic|yandex|elevenlabs), либо из TTS_PROVIDER в .env старой записи
(local|yandex|cloud). Оба варианта обязаны работать.

Синтез подменён: проверяются разбор имени и HTTP-коды, а не звук.
"""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import webapi

ALL_BACKENDS = ("supertonic", "yandex", "elevenlabs")


@pytest.fixture()
def tts(monkeypatch):
    calls: list[str] = []

    async def fake(text: str) -> tuple[bytes, str]:
        calls.append(text)
        return b"RIFF", "audio/wav"

    monkeypatch.setattr(webapi, "TTS_BACKENDS", dict.fromkeys(ALL_BACKENDS, fake))
    app = FastAPI()
    webapi.install(app)
    return TestClient(app), calls


def post_tts(fixture: tuple, body: dict):
    return fixture[0].post("/api/tts", json={"text": "привет", **body})


def test_default_provider_is_the_free_offline_one(tts, monkeypatch):
    monkeypatch.delenv("TTS_PROVIDER", raising=False)
    response = post_tts(tts, {})
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/wav"
    assert tts[1] == ["привет"]


@pytest.mark.parametrize(
    ("env", "expected"),
    [("local", "supertonic"), ("cloud", "elevenlabs"), ("yandex", "yandex"), ("", "supertonic")],
)
def test_env_provider_names(tts, monkeypatch, env, expected):
    monkeypatch.setenv("TTS_PROVIDER", env)
    assert webapi._resolve_provider(None) == expected


def test_request_wins_over_env(tts, monkeypatch):
    monkeypatch.setenv("TTS_PROVIDER", "cloud")
    assert webapi._resolve_provider("supertonic") == "supertonic"
    assert post_tts(tts, {"provider": "yandex"}).status_code == 200


@pytest.mark.parametrize("requested", [None, "", "   "])
def test_empty_provider_falls_back_to_default(tts, monkeypatch, requested):
    monkeypatch.delenv("TTS_PROVIDER", raising=False)
    assert post_tts(tts, {"provider": requested}).status_code == 200
    assert tts[1] == ["привет"]


@pytest.mark.parametrize("requested", ["browser", "кошка", "elevenlabs-v2"])
def test_unknown_provider_is_rejected(tts, monkeypatch, requested):
    monkeypatch.delenv("TTS_PROVIDER", raising=False)
    response = post_tts(tts, {"provider": requested})
    assert response.status_code == 400
    assert "unknown provider" in response.text


def test_empty_text_is_rejected(tts):
    assert tts[0].post("/api/tts", json={"text": "   "}).status_code == 400
