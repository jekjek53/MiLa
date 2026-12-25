"""Быстрая проверка YandexTTSService: синтез фразы и запись WAV."""

import asyncio
import os
import wave

from dotenv import load_dotenv

load_dotenv(override=True)


async def main() -> None:
    from yandex_tts import YandexTTSService, decode_mp3

    svc = YandexTTSService(
        api_key=os.getenv("YANDEX_API_KEY") or "",
        voice=os.getenv("YANDEX_VOICE") or "alena",
    )
    text = "Привет! Я Аня, твоя цифровая подружка. Проверяем новый голос."
    mp3 = await svc._fetch_mp3(text)
    print(f"mp3_bytes={len(mp3)}")
    pcm, rate = await asyncio.to_thread(decode_mp3, mp3, svc._sample_rate)
    print(f"pcm_bytes={len(pcm)} rate={rate} duration={len(pcm) / (2 * rate):.2f}s")

    out = "voice_samples/yandex_alena.wav"
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm)
    print(f"saved {out}")


asyncio.run(main())
