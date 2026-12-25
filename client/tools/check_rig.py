"""Годность собранного рига: что двигает каждая цель и не ломает ли она пластину.

    python3 tools/check_rig.py src/assets/mila/rig.json
    python3 tools/check_rig.py src/assets/face/rig.json      # Вера, для сверки

`check_frames.py` мерит кадры до сборки, этот файл — после. Пиксельныйdiff по
скриншотам для этого не годится: `FaceRig` непрерывно дышит и дрейфует головой,
поэтому два кадра различаются по всему лицу, а не по нужной группе. Здесь
считаются сами векторы целей `rig.json` по группам вершин.

Что проверяется:

  1. **цель двигает свою группу** и не двигает чужие — иначе «улыбка» поднимет
     брови, а «брови» раздвинут губы;
  2. **фон не едет** (решётка вне лица): `inHead` обязан гасить цели, кроме рта;
  3. **UV-координаты пластин не вылезают за кроп** — за кропом текстура
     берётся с края (`CLAMP_TO_EDGE`), и там обычно чёрный заполнитель полости
     рта: вылезла UV → на лице чёрный кусок;
  4. **индексы влезут в Uint16** (`FaceRig` грузит их как UNSIGNED_SHORT);
  5. есть ли обязательные цели `open`/`blinkL`/`blinkR` — без них `FaceRig`
     падает в `update()`, а не деградирует красиво.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_face_rig import BROW, CHEEK, EYE_L, EYE_R, JAW, LIP_RING, LIPS_OUTER

# к какой группе обязана прикладывать силу цель; пустой список — «любая, но не фон»
OWNER = {
    "open": ("губы", "челюсть"),
    "openSoft": ("губы",),
    "blinkL": ("глаза",),
    "blinkR": ("глаза",),
    "smile": ("губы", "щёки"),
    "frown": ("губы",),
    "wide": ("губы",),
    "pucker": ("губы",),
    "press": ("губы",),
    "upperLip": ("губы",),
    "browUp": ("брови",),
    "browInner": ("брови",),
    "browDown": ("брови",),
    "lidUp": ("глаза",),
    "squint": ("глаза",),
    "smirk": ("губы",),
}
MIN_SIGNAL = 2.0  # px — ниже этого канал визуально не существует
MAX_OTHER = 8.0  # px — чужая группа не должна ехать сильнее
MAX_BG = 2.5  # px — решётка фона


def main(path: Path) -> int:
    rig = json.loads(path.read_text())
    n = rig["count"]
    pos = np.array(rig["pos"], float).reshape(-1, 2)
    face = np.array([i for i in range(468) if i < len(pos)])
    grid = np.arange(468, n)
    groups = {
        "глаза": np.array(EYE_L + EYE_R, int),
        "губы": np.array(LIP_RING + LIPS_OUTER, int),
        "брови": np.array(BROW, int),
        "челюсть": np.array(JAW, int),
        "щёки": np.array(CHEEK, int),
    }
    groups["лицо"] = face
    if len(grid):
        groups["фон"] = grid

    bad = 0
    print(f"{path}: вершин {n}, треугольников {(len(rig['skin']) + len(rig['eyes']) + len(rig['mouth'])) // 3}")

    # размеры плоских массивов: ошибка в сборке (например, broadcasting вместо
    # усреднения) превращает rig.json в гигабайты, и это должно быть видно сразу
    flat = {
        "pos": 2, "uvA": 2, "uvK": 2, "z": 1, "wA": 1, "wK": 1, "wHead": 1, "wBody": 1,
    }
    for key, per in flat.items():
        got = len(rig[key])
        if got != n * per:
            print(f"FAIL {key}: {got} значений, ожидалось {n * per}")
            bad += 1
    for name, flat_v in rig["targets"].items():
        if len(flat_v) != n * 2:
            print(f"FAIL цель {name}: {len(flat_v)} значений, ожидалось {n * 2}")
            bad += 1
    if abs(float(np.max(rig["z"])) ) > 400:
        print(f"FAIL z вне разумных пределов: {float(np.max(rig['z'])):.0f} px")
        bad += 1

    for key in ("skin", "eyes", "mouth"):
        idx = np.array(rig[key], int)
        if len(idx) == 0 or len(idx) % 3:
            print(f"FAIL {key}: {len(idx)} индексов — не кратно трём")
            bad += 1
        if idx.size and idx.max() >= n:
            print(f"FAIL {key}: индекс {idx.max()} >= count {n}")
            bad += 1
        if idx.size and idx.max() >= 65536:
            print(f"FAIL {key}: не влезает в Uint16")
            bad += 1
    for key in ("open", "blinkL", "blinkR"):
        if key not in rig["targets"]:
            print(f"FAIL нет цели {key}: FaceRig упадёт в update()")
            bad += 1

    # пластины: доля вершин со значимым весом, у которых UV ушла за кроп
    for plate, uv_key, crop_key in (("aa", "uvA", "aa"), ("blink", "uvK", "blink")):
        uv = np.array(rig[uv_key], float).reshape(-1, 2)
        w = np.array(rig["wA" if plate == "aa" else "wK"], float)
        x0, y0, x1, y1 = rig["crop"][crop_key]
        live = w > 0.05
        out = live & ((uv[:, 0] < x0) | (uv[:, 0] > x1) | (uv[:, 1] < y0) | (uv[:, 1] > y1))
        share = float(out.sum() / max(1, live.sum()))
        mark = "OK  " if share < 0.15 else ("FAIL" if share > 0.4 else "WARN")
        print(f"{mark} пластина {plate}: {out.sum()}/{live.sum()} вершин ({share:.0%}) смотрят за пределы кропа")
        bad += mark == "FAIL"

    print(f"\n{'цель':10s} " + "".join(f"{k:>13s}" for k in groups))
    # цели в rig.json — это смещения вершин (FaceRig делает rest += target * w),
    # а не позиции: сравнивать их с pos бессмысленно
    for name, flat in rig["targets"].items():
        t = np.array(flat, float).reshape(-1, 2)
        d = np.hypot(t[:, 0], t[:, 1])
        # среднее по группе пряжет локальное движение (цель может работать по
        # одному веку из тридцати точек), поэтому вердикт по 90-му перцентилю:
        # у рабочих каналов Веры среднее 1.5-1.7 px при заметном эффекте
        row = {k: (float(d[g].mean()), float(np.percentile(d[g], 90))) if len(g) else (0.0, 0.0) for k, g in groups.items()}
        own = OWNER.get(name, ())
        peak = max((row[k][1] for k in own), default=0.0)
        other = max((row[k][1] for k in groups if k not in own and k not in ("лицо", "фон")), default=0.0)
        bg = row.get("фон", (0.0, 0.0))[1]
        marks = []
        if peak < MIN_SIGNAL:
            marks.append(f"цель не двигается ({peak:.1f} px)")
        if other > MAX_OTHER and other > peak:
            marks.append(f"едет чужая группа ({other:.1f} px)")
        if name != "open" and bg > MAX_BG:
            marks.append(f"фон тянется ({bg:.1f} px)")
        if marks:
            bad += 1
        tag = "FAIL " if "не двигается" in " ".join(marks) else ("WARN " if marks else "OK   ")
        cells = "".join(f"{row[k][0]:7.2f}/{row[k][1]:5.2f}" for k in groups)
        print(f"{tag}{name:10s} {cells}" + ("  ← " + "; ".join(marks) if marks else ""))
    print("\nсмещение вершин, px: среднее/90-й перцентиль. «лицо» — 468 точек, «фон» — решётка вне овала")
    print(f"итог: {'годен' if not bad else f'{bad} замечаний'}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1]) if len(sys.argv) > 1 else Path("src/assets/mila/rig.json")))
