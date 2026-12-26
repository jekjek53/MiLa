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

import cv2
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

    # --- LUT рта: структура, покрытие кропом и честность клеток ---
    lut = rig.get("lut")
    if lut:
        print(f"OK   lut: клеток {len(lut['states'])} ({', '.join(lut['states'])}), бокс {lut['box']}, ячейка {lut['cell']}")
        states, uvs = lut["states"], lut["uvTargets"]
        if len(states) != len(uvs) or not 1 <= len(states) <= 9:
            print(f"FAIL lut: states={len(states)} uvTargets={len(uvs)}")
            bad += 1
        else:
            x0, y0, x1, y1 = lut["box"]
            w = np.array(rig["wA"], float) > 0.05
            miss = 0
            for name, tgt in zip(states, uvs):
                uv = pos + (np.array(rig["targets"][tgt], float).reshape(-1, 2) if tgt else 0.0)
                out = w & ((uv[:, 0] < x0) | (uv[:, 0] > x1) | (uv[:, 1] < y0) | (uv[:, 1] > y1))
                share = float(out.sum() / max(1, w.sum()))
                if share > 0.15:
                    print(f"FAIL lut клетка {name}: {out.sum()}/{w.sum()} губных вершин за боксом LUT")
                    miss += 1
            bad += min(1, miss)
            # содержимое клеток: сверяем lut.jpg с base.jpg. «rest» обязана
            # совпадать с базой (иначе в покое лицо подменится другой фоткой),
            # а снятые состояния — отличаться (иначе генератор вернул копию)
            from build_face_rig import imread
            lut_im = imread(str(path.parent / "lut.jpg"))
            base_im = imread(str(path.parent / "base.jpg"))
            cw, chh = lut["cell"]
            if lut_im is None or base_im is None:
                print("FAIL lut: не читается lut.jpg/base.jpg")
                bad += 1
            else:
                def cell(i):
                    return lut_im[(i // 3) * chh : (i // 3 + 1) * chh, (i % 3) * cw : (i % 3 + 1) * cw]
                def crop(i):
                    return base_im[int(y0) + (i // 3) * 0 : int(y1), int(x0) : int(x1)]
                rest_i = states.index("rest") if "rest" in states else -1
                if rest_i >= 0:
                    b = cv2.resize(crop(rest_i).astype(np.float32), (cw, chh))
                    d = float(np.abs(cell(rest_i).astype(np.float32) - b).mean())
                    if d > 12:
                        print(f"FAIL lut rest: отличается от base на {d:.1f} (ожидаем то же лицо)")
                        bad += 1
                for i, name in enumerate(states):
                    if name == "rest":
                        continue
                    tgt = uvs[i]
                    if not tgt:
                        continue
                    moved = np.hypot(*np.array(rig["targets"][tgt], float).reshape(-1, 2)[w].T)
                    if np.percentile(moved, 90) < 2:
                        continue  # клетка почти не двигается — сравнение бессмысленно
                    if rest_i >= 0 and float(np.abs(cell(i).astype(np.float32) - cell(rest_i).astype(np.float32)).mean()) < 4:
                        print(f"WARN lut клетка {name}: идентична rest — кадр, похоже, копия базы")
                        bad += 1

    # геометрия группы рта: вторым проходом FaceRig рисует полость. В покое это
    # шов по линии смыкания (build_face_rig намеренно кладёт LIP_RING на seam),
    # при open=1 цель `open` раскрывает её до кантура губ кадра aa — тогда она
    # закрывает полость фотографией. Узкий bbox в покое — не дефект; дефект это
    # когда полость не раскрывается (тогда под mesh остаётся дыра).
    mv = sorted(set(rig["mouth"]))
    if mv:
        P, O = rig["pos"], rig["targets"]["open"]
        cb = rig["crop"]["mouth"]
        ref = float((cb[2] - cb[0]) * (cb[3] - cb[1])) or 1.0

        def bbox(add):
            xs = [P[2 * i] + (O[2 * i] if add else 0.0) for i in mv]
            ys = [P[2 * i + 1] + (O[2 * i + 1] if add else 0.0) for i in mv]
            return (max(xs) - min(xs)) * (max(ys) - min(ys)) / ref

        rest, op = bbox(False), bbox(True)
        verdict = "раскрывается до кантура губ" if op >= 0.1 and op >= rest * 3 else "НЕ раскрывается — полость не закроется пластиной"
        print(f"INFO группа рта: {len(mv)} вершин, bbox {rest:.0%} бокса в покое -> {op:.0%} при open=1 — {verdict}")
        if op < 0.1:
            bad += 1
    # пластина рта: источник «чёрного рта». Считается по самой пластине (её RGB и
    # альфа), а не по mouth.jpg: раньше проверка путала эти два файла и показывала
    # 0% светлых пикселей при нормальных зубах. Пороги по фактическим сборкам:
    # фотография полости даёт альфу 8.0%, p95 113-172, светлых 2.8-36.2%;
    # старая синтетика — 4.3-4.9%, p95 68-135, светлых 0.0-9.1%.
    teeth_p = path.parent / "teeth.png"
    mouth_p = path.parent / "mouth.jpg"
    if teeth_p.exists() and mouth_p.exists():
        tp = cv2.imread(str(teeth_p), cv2.IMREAD_UNCHANGED)  # imread() режет альфу
        mp = imread(str(mouth_p))
        if tp is not None and mp is not None:
            four = tp.ndim == 3 and tp.shape[2] == 4
            op = (tp[..., 3] > 128) if four else np.ones(tp.shape[:2], bool)
            lum = tp[..., 2] * 0.2126 + tp[..., 1] * 0.7152 + tp[..., 0] * 0.0722 if four else np.zeros(tp.shape[:2])
            inside = lum[op] if op.any() else np.array([0.0])
            opaque = float(op.mean())
            white = float((inside > 120).mean())
            p95 = float(np.percentile(inside, 95))
            fl = mp[..., 2] * 0.2126 + mp[..., 1] * 0.7152 + mp[..., 0] * 0.0722 if mp.ndim == 3 else mp
            floor = float(fl[op].mean()) if op.any() else 0.0
            if opaque < 0.06 or white < 0.02 or p95 < 100:
                bad += 1
                print(f"WARN пластина рта: непрозрачных {opaque:.1%}, светлых {white:.1%}, p95 {p95:.0f}, пол {floor:.1f} — в полости нет зубов, шейдер stamp'ит тёмный прямоугольник")
            else:
                print(f"OK   пластина рта: непрозрачных {opaque:.1%}, светлых {white:.1%}, p95 {p95:.0f}, средняя пола {floor:.1f}")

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
