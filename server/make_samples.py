import os
import sys
import time

import httpx

KEY = os.environ.get("SPRUTDOCK_API_KEY", "").strip()
if not KEY:
    sys.exit("Нужен SPRUTDOCK_API_KEY в окружении (см. server/.env.example)")
H = {"Authorization": "Bearer " + KEY}
OUT = os.path.join(os.path.dirname(__file__), "voice_samples")
os.makedirs(OUT, exist_ok=True)

TEXT = (
    "Привет! Я Мила, твоя цифровая подружка. "
    "Слушай, ну зато кофе вкусный, согласись?"
)

for voice in ["lily", "sarah", "alice", "jessica", "bella"]:
    t0 = time.time()
    r = httpx.post(
        "https://sprutdock.ru/v1/audio/speech",
        headers=H,
        json={
            "model": "elevenlabs/eleven-flash-v2.5",
            "input": TEXT,
            "voice": voice,
            "response_format": "mp3",
        },
        timeout=60,
    )
    dt = time.time() - t0
    if r.status_code == 200:
        path = os.path.join(OUT, f"{voice}.mp3")
        with open(path, "wb") as fh:
            fh.write(r.content)
        print(f"OK {voice} {dt:.2f}s -> {path}")
    else:
        print(f"FAIL {voice} {r.status_code} {r.text[:150]}")
