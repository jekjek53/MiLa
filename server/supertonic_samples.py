import os
import time

import numpy as np
import soundfile as sf
from supertonic import TTS

OUT = os.path.join(os.path.dirname(__file__), "voice_samples", "supertonic")
os.makedirs(OUT, exist_ok=True)

TEXT = (
    "Привет! Я Мила, твоя цифровая подружка. "
    "Слушай, ну зато кофе вкусный, согласись?"
)

t0 = time.time()
tts = TTS(model="supertonic-3", auto_download=True)
print(f"init/download: {time.time() - t0:.1f}s, sample_rate={tts.sample_rate}")

for voice in ["F1", "F2", "F3", "F4", "F5"]:
    style = tts.get_voice_style(voice)
    t1 = time.time()
    wav, dur = tts.synthesize(TEXT, voice_style=style, lang="ru")
    dt = time.time() - t1
    audio = np.asarray(wav, dtype=np.float32).reshape(-1)
    path = os.path.join(OUT, f"{voice}.wav")
    sf.write(path, audio, tts.sample_rate)
    rtf = dt / float(np.asarray(dur).reshape(-1)[0])
    print(f"{voice}: audio={float(np.asarray(dur).reshape(-1)[0]):.2f}s synth={dt:.2f}s RTF={rtf:.2f} -> {path}")
