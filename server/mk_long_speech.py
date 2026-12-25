"""Синтез длинной непрерывной фразы для проверки лимитатора речи."""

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
    text = (
        "Слушай, я тут думаю, что нам стоит завтра с утра выйти на пробежку, "
        "потом зайти в магазин за продуктами, приготовить вместе завтрак, "
        "а вечером посмотреть какой-нибудь фильм, может даже тот самый, "
        "который ты мне вчера советовала, и вообще провести день не за экранами."
    )
    mp3 = await svc._fetch_mp3(text)
    pcm, rate = await asyncio.to_thread(decode_mp3, mp3, svc._sample_rate)
    dur = len(pcm) / (2 * rate)
    print(f"duration={dur:.2f}s")
    out = "long_speech.wav"
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm)
    print(f"saved {out}")


asyncio.run(main())
