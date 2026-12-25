"""Локальный TTS-сервис Supertonic 3 для Pipecat (бесплатно, офлайн)."""

import asyncio
from collections.abc import AsyncGenerator
from dataclasses import dataclass

import numpy as np
from loguru import logger
from pipecat.frames.frames import ErrorFrame, Frame
from pipecat.services.settings import TTSSettings
from pipecat.services.tts_service import TTSService


@dataclass
class SupertonicTTSSettings(TTSSettings):
    """Defaults fields, чтобы validate_complete не ругался на NOT_GIVEN."""

    model: str | None = "supertonic-3"
    voice: str | None = "F2"
    language: str | None = "ru"


class SupertonicTTSService(TTSService):
    """Supertonic 3 (99M, ONNX, CPU) — локальный синтез речи.

    Голоса: 'F1'..'F5' (женские), 'M1'..'M5' (мужские).
    Русский язык: lang='ru'.
    """

    Settings = SupertonicTTSSettings


    def __init__(self, *, voice: str = "F2", lang: str = "ru", **kwargs):
        super().__init__(**kwargs)
        from supertonic import TTS

        self._voice_name = voice
        self._lang = lang
        self._tts = TTS(model="supertonic-3", auto_download=True)
        self._style = self._tts.get_voice_style(voice)
        logger.info(
            f"Supertonic loaded: voice={voice} lang={lang} sample_rate={self._tts.sample_rate}"
        )

    def can_generate_metrics(self) -> bool:
        return True

    async def run_tts(self, text: str, context_id: str) -> AsyncGenerator[Frame, None]:
        try:
            await self.start_tts_usage_metrics(text)

            # Синтез — тяжёлый CPU-расчёт, уводим в поток, чтобы не
            # блокировать event loop пайплайна
            wav, _duration = await asyncio.to_thread(
                self._tts.synthesize, text, voice_style=self._style, lang=self._lang
            )

            audio = np.asarray(wav, dtype=np.float32).reshape(-1)
            pcm = (np.clip(audio, -1.0, 1.0) * 32767.0).astype(np.int16).tobytes()

            async def chunks() -> AsyncGenerator[bytes, None]:
                yield pcm

            async for frame in self._stream_audio_frames_from_iterator(
                chunks(),
                in_sample_rate=self._tts.sample_rate,
                context_id=context_id,
            ):
                await self.stop_ttfb_metrics()
                yield frame
        except Exception as e:
            logger.error(f"{self} exception: {e}")
            yield ErrorFrame(error=f"Supertonic TTS error: {e}")
        finally:
            logger.debug(f"{self}: Finished TTS [{text}]")
            await self.stop_ttfb_metrics()
