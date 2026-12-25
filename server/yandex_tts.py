"""Yandex SpeechKit TTS для Pipecat (облако, ключ Яндекс Облака).

Аутентификация — заголовок ``Authorization: API-Key ...`` (не Bearer).
API отдаёт mp3 (формат pcm для голоса alena не поддерживается),
поэтому поток декодируется в PCM int16 моно через PyAV.
"""

import asyncio
import io
from collections.abc import AsyncGenerator

import av
import httpx
from loguru import logger
from pipecat.frames.frames import ErrorFrame, Frame
from pipecat.services.settings import TTSSettings
from pipecat.services.tts_service import TTSService

ENDPOINT = "https://tts.api.cloud.yandex.net/speech/v1/tts:synthesize"


def decode_mp3(data: bytes, sample_rate: int | None = None) -> tuple[bytes, int]:
    """mp3 → (сырой PCM int16 моно, частота дискретизации).

    ``sample_rate`` — если задан, поток пересэмпливается в эту частоту;
    иначе остаётся родная частота файла.
    """
    with av.open(io.BytesIO(data)) as container:
        stream = container.streams.audio[0]
        resampler = None
        rate = sample_rate
        out = bytearray()
        for frame in container.decode(stream):
            if resampler is None:
                rate = rate or frame.sample_rate
                resampler = av.AudioResampler(
                    format="s16", layout="mono", rate=rate
                )
            for resampled in resampler.resample(frame):
                out += resampled.to_ndarray().tobytes()
        if resampler is None:
            raise RuntimeError("Yandex TTS: mp3 stream has no audio frames")
        for resampled in resampler.resample(None):
            out += resampled.to_ndarray().tobytes()
        return bytes(out), int(rate)


class YandexTTSService(TTSService):
    """Синтез речи Яндекс SpeechKit (голоса alena / oksana / ermil)."""

    def __init__(
        self,
        *,
        api_key: str,
        voice: str = "alena",
        sample_rate: int = 24000,
        lang: str = "ru-RU",
        **kwargs,
    ):
        super().__init__(
            settings=TTSSettings(model="yandex-speechkit", voice=voice, language=lang),
            **kwargs,
        )
        if not api_key:
            raise ValueError("YandexTTSService: YANDEX_API_KEY is empty")
        self._api_key = api_key
        self._voice = voice
        self._sample_rate = sample_rate
        self._lang = lang
        self._client = httpx.AsyncClient(timeout=httpx.Timeout(60.0, connect=10.0))
        logger.info(f"Yandex TTS: voice={voice} sample_rate={sample_rate}")

    def can_generate_metrics(self) -> bool:
        return True

    async def _fetch_mp3(self, text: str) -> bytes:
        data = {
            "text": text,
            "lang": self._lang,
            "voice": self._voice,
            "format": "mp3",
        }
        headers = {"Authorization": f"API-Key {self._api_key}"}
        response = await self._client.post(ENDPOINT, headers=headers, data=data)
        if response.status_code != 200:
            raise RuntimeError(
                f"Yandex TTS {response.status_code}: {response.text[:400]}"
            )
        return response.content

    async def run_tts(self, text: str, context_id: str) -> AsyncGenerator[Frame, None]:
        text = (text or "").strip()
        if not text:
            return
        try:
            await self.start_tts_usage_metrics(text)

            mp3 = await self._fetch_mp3(text)
            pcm, rate = await asyncio.to_thread(
                decode_mp3, mp3, self._sample_rate
            )
            if not pcm:
                raise RuntimeError("Yandex TTS: decoded to empty audio")

            async def chunks() -> AsyncGenerator[bytes, None]:
                step = 4096
                for offset in range(0, len(pcm), step):
                    yield pcm[offset : offset + step]

            async for frame in self._stream_audio_frames_from_iterator(
                chunks(),
                in_sample_rate=rate,
                context_id=context_id,
            ):
                await self.stop_ttfb_metrics()
                yield frame
        except Exception as e:
            logger.error(f"{self} exception: {e}")
            yield ErrorFrame(error=f"Yandex TTS error: {e}")
        finally:
            logger.debug(f"{self}: Finished TTS [{text}]")
            await self.stop_ttfb_metrics()
