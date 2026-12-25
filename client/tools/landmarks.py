"""Лендмарки лица персонажа: 478 точек MediaPipe на каждый кадр.

    python3 tools/landmarks.py [каталог кадров]      # по умолчанию tools/robot

Позой считается любой PNG каталога, кроме служебных (`reference`, `*_diff`):
список кадров не зашит в код — сколько кадров снято (или сгенерировано), столько
и меряем. На выходе:

  lm.json   {поза: [[x, y] x 478]} в пикселях кадра — вход сборки рига
  lmz.json  глубина z позы base — из неё получается меш
  <поза>_diff.png  |кадр - base| * 4 — глазами видно, где двигается лицо
  sheet.jpg        все позы и диффы одной картинкой

Печатается таблица опорных точек: по ней видно, даёт ли кадр сигнал в нужной
группе (веки/губы/брови). Годность кадра целиком меряет check_frames.py —
он же и объясняет, зачем нужно жёсткое совмещение.
"""

from __future__ import annotations

import json
import sys
import urllib.request
from pathlib import Path

import cv2
import mediapipe as mp
import numpy as np
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision as mp_vision

MODEL = "/tmp/f.task"
URL = (
    "https://storage.googleapis.com/mediapipe-models/face_landmarker/"
    "face_landmarker/float16/1/face_landmarker.task"
)
SKIP = {"reference", "sheet"}
# опорные точки: имя -> индекс в 478 точках MediaPipe
NAMES = {
    "irisL": 468,
    "irisR": 473,
    "LeyeOut": 33,
    "LeyeIn": 133,
    "LeyeTop": 159,
    "LeyeBot": 145,
    "ReyeIn": 362,
    "ReyeOut": 263,
    "ReyeTop": 386,
    "ReyeBot": 374,
    "mouthL": 61,
    "mouthR": 291,
    "upLipTop": 0,
    "upLipIn": 13,
    "loLipIn": 14,
    "loLipBot": 17,
    "chin": 152,
    "nose": 1,
    "LbrowIn": 55,
    "LbrowMid": 105,
    "LbrowOut": 46,
    "RbrowIn": 285,
    "RbrowMid": 334,
    "RbrowOut": 276,
    "Lface": 234,
    "Rface": 454,
    "top": 10,
}


def poses_in(root: Path) -> list[str]:
    """PNG-позы каталога в стабильном порядке: base первым, дальше по алфавиту."""
    found = [
        p.stem
        for p in sorted(root.glob("*.png"))
        if not p.stem.endswith("_diff") and p.stem not in SKIP
    ]
    return (["base"] + [p for p in found if p != "base"]) if "base" in found else found


def detect(root: Path, poses: list[str]) -> tuple[dict, list]:
    if not Path(MODEL).exists():
        urllib.request.urlretrieve(URL, MODEL)
    tracker = mp_vision.FaceLandmarker.create_from_options(
        mp_vision.FaceLandmarkerOptions(
            base_options=mp_python.BaseOptions(model_asset_path=MODEL)
        )
    )
    out: dict[str, list] = {}
    depth: list = []
    for name in poses:
        image = cv2.imread(str(root / f"{name}.png"))
        if image is None:
            print(f"  пропуск {name}: не читается")
            continue
        h, w = image.shape[:2]
        result = tracker.detect(
            mp.Image(image_format=mp.ImageFormat.SRGB, data=cv2.cvtColor(image, cv2.COLOR_BGR2RGB))
        )
        if not result.face_landmarks:
            print(f"  БРАК {name}: лицо не найдено — кадр в риг не пойдёт")
            continue
        points = result.face_landmarks[0]
        out[name] = [[p.x * w, p.y * h] for p in points]
        if name == "base":
            depth = [p.z for p in points]
        print(f"  {name}: {w}x{h}, {len(points)} точек")
    return out, depth


def main(root: Path) -> int:
    poses = poses_in(root)
    if not poses:
        print(f"в {root} нет PNG-кадров")
        return 2
    if "base" not in poses:
        print(f"в {root} нет base.png — без него некуда совмещать остальные позы")
        return 2
    print(f"позы: {', '.join(poses)}")
    lm, depth = detect(root, poses)
    if not lm or "base" not in lm:
        print("не снято ни одного лица — мерить нечего")
        return 1

    base = np.array(lm["base"])
    print("\n" + " " * 11 + "".join(f"{n:>16s}" for n in lm))
    for key, idx in NAMES.items():
        row = "".join(f"{str(np.round(np.array(lm[n])[idx]).astype(int).tolist()):>16s}" for n in lm)
        print(f"{key:11s}{row}")

    (root / "lm.json").write_text(json.dumps(lm))
    (root / "lmz.json").write_text(json.dumps(depth))
    print(f"\nlm.json: {len(lm)} поз, lmz.json: глубина base")

    ref = cv2.imread(str(root / "base.png")).astype(np.float32)
    used = ["base"]
    for name in lm:
        if name == "base":
            continue
        diff = np.abs(cv2.imread(str(root / f"{name}.png")).astype(np.float32) - ref)
        print(f"  diff {name}: {diff.mean():.2f}")
        cv2.imwrite(str(root / f"{name}_diff.png"), np.clip(diff * 4, 0, 255).astype(np.uint8))
        used.append(f"{name}_diff")
    sheet = np.hstack([cv2.imread(str(root / f"{f}.png")) for f in used])
    cv2.imwrite(str(root / "sheet.jpg"), cv2.resize(sheet, None, fx=0.4, fy=0.4))
    print(f"sheet.jpg: {', '.join(used)}")
    return 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1]) if len(sys.argv) > 1 else Path("tools/robot")))
