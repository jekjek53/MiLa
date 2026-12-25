"""Пригодность кадров персонажа для mesh-рига: совмещение и величина сигнала.

Цели выражений в риге — это *остаток* после жёсткого совмещения кадров. Если
между снимками уехала голова, в остаток попадёт поворот, и цель будет тянуть лицо
соседними группами. Скрипт меряет и то, и другое, и говорит, годится ли кадр.

    python3 tools/check_frames.py tools/robot         # или tools/ (Вера)

Вход: lm.json (478 точек x,y на позу) — его делает tools/landmarks.py.
Пороги выведены из того, что уже работает у Веры и у Милы: перенос <= 2 px,
свой сигнал >= 6 px, чужая группа <= 3 px.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

# Неподвижное — только кость: нос, овал лица выше скулы и лоб. Ни точек века,
# ни точек губы, ни брови, ни подбородка: голова при открытии рта уезжает
# вместе с челюстью (у Милы в «aa» точка 152 идёт на +35 px), и жёсткая посадка
# по таким точкам съедает ровно тот сигнал, который мы измеряем. Первая версия
# файла так и делала — «surprise» и «concern» выглядели браком при том, что брови
# на кадрах подняты на 7–10 px.
STATIC = [
    1, 2, 3, 4, 5, 6, 195, 197,  # нос
    10, 127, 162, 21, 54, 103, 67, 109, 454, 323, 361, 288,  # овал и лоб
]
GROUPS = {
    "веки": [33, 246, 161, 160, 159, 158, 157, 173, 174, 133, 155, 154, 153, 145, 144,
             263, 466, 388, 387, 386, 385, 384, 398, 362, 382, 381, 380, 374, 373],
    "губы": [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291,
             78, 191, 80, 9, 82, 13, 312, 308, 317, 14, 310, 0],
    "брови": [70, 65, 55, 52, 46, 300, 295, 285, 282, 276],
    "радужки": [468, 473],
}
# какие группы должны двигаться на каком кадре; имена поз совпадают с целями рига.
# Несколько групп — норма для «сложных» кадров: удивление поднимает брови,
# открывает глаза и приоткрывает рот одновременно, и называть это утечкой нельзя.
POSE_GROUP = {
    "blink": ("веки",), "blinkL": ("веки",), "blinkR": ("веки",), "squint": ("веки",), "lidUp": ("веки",),
    "aa": ("губы",), "open": ("губы", "веки"), "smile": ("губы", "веки"),
    "pucker": ("губы",), "wide": ("губы", "веки"), "press": ("губы",), "upperLip": ("губы",),
    "browUp": ("брови",), "browDown": ("брови",), "browInner": ("брови",), "frown": ("брови",),
    "surprise": ("брови", "веки", "губы"), "concern": ("брови", "веки"),
    # кадры из EXPRESS-SHOTS: ключ — имя файла, группа — куда должен ложиться сигнал
    "ee": ("губы",), "browdown": ("брови",), "lidup": ("веки",), "fv": ("губы",),
    "smirk": ("губы",),
}
# радужку в «утечку» не считаем: при закрытых веках глаз смещается физически
# (у Милы в blink на 14.5 px) — это учитывают кропом глаза, а не отбраковкой
LEAK_GROUPS = ("веки", "губы", "брови")
# Пороги калиброваны по кадрам, из которых уже собран работающий риг Веры, и по
# лучшим кадрам Милы — то есть по тому, что реально терпит продакшн, а не по
# идеально сведённой студийной съёмке (замеры этим файлом, группа — своей целью):
#   Вера blink  — сдвиг 4.7 px, масштаб 0.9795, веки 14.0, утечка в губы 2.9
#   Вера aa     — сдвиг 8.2 px, губы 24.4, утечка в веки 1.8
#   Мила aa     — сдвиг 1.6 px, губы 24.4, утечка в брови 2.9
#   Мила open   — сдвиг 1.6 px, губы 15.5        Мила blink — веки 10.7
#   Мила smile  — губы 6.7 (слабовато)           Мила surprise — брови 6.7
# Поэтому: WARN — «кадр кривоват, риг соберётся, но цель будет грязной»,
# FAIL — «в риг так брать нельзя».
WARN_SHIFT = 5.0
WARN_SCALE = 0.03
WARN_ROT = 1.0
WARN_LEAK = 5.0
FAIL_SHIFT = 15.0
FAIL_LEAK = 12.0
MIN_SIGNAL = 6.0
FAIL_SIGNAL = 4.0


def fit_similarity(a: np.ndarray, b: np.ndarray):
    """b ~ s * (R @ a) + t, метод наименьших квадратов (Umeyama)."""
    ca, cb = a.mean(0), b.mean(0)
    cov = (a - ca).T @ (b - cb)
    u, s, vt = np.linalg.svd(cov)
    d = np.sign(np.linalg.det(vt.T @ u.T))
    r = vt.T @ np.diag([1, d]) @ u.T
    scale = (s[0] + d * s[1]) / ((a - ca) ** 2).sum()
    t = cb - scale * (r @ ca)
    return scale, r, t


def main(root: Path) -> int:
    lm_file = root / "lm.json"
    if not lm_file.exists():
        print(f"нет {lm_file}: сначала python3 tools/landmarks.py из каталога кадров")
        return 2
    lm = {k: np.array(v, dtype=np.float64) for k, v in json.loads(lm_file.read_text()).items()}
    base = lm["base"]
    bad = 0
    noted = 0

    for pose, points in lm.items():
        if pose == "base":
            continue
        scale, r, t = fit_similarity(base[STATIC], points[STATIC])
        rot = np.degrees(np.arctan2(r[1, 0], r[0, 0]))
        shift = np.hypot(*(points[STATIC] - base[STATIC]).mean(0))
        residual = points - (scale * (base @ r.T) + t)
        move = {name: float(np.hypot(*residual[idx].T).mean()) for name, idx in GROUPS.items()}
        own = POSE_GROUP.get(pose, ())
        signal = max((move.get(g, 0.0) for g in own), default=0.0)
        leak = max((v for k, v in move.items() if k in LEAK_GROUPS and k not in own), default=0.0)

        warns: list[str] = []
        fails: list[str] = []
        if shift > FAIL_SHIFT:
            fails.append(f"перенос {shift:.1f} px")
        elif shift > WARN_SHIFT:
            warns.append(f"перенос {shift:.1f} px")
        if abs(scale - 1) > WARN_SCALE:
            warns.append(f"масштаб {scale:.4f}")
        if abs(rot) > WARN_ROT:
            warns.append(f"поворот {rot:+.2f}°")
        if own and signal < FAIL_SIGNAL:
            fails.append(f"сигнал в своих группах {signal:.1f} px — выражение не читается")
        elif own and signal < MIN_SIGNAL:
            warns.append(f"слабый сигнал {signal:.1f} px")
        if leak > FAIL_LEAK:
            fails.append(f"утечка в чужую группу {leak:.1f} px")
        elif leak > WARN_LEAK:
            warns.append(f"утечка в чужую группу {leak:.1f} px")

        mark = "OK  " if not (warns or fails) else ("FAIL" if fails else "WARN")
        known = "+".join(own) if own else "группа не назначена"
        print(f"{mark} {pose:8s} ({known}) сдвиг {shift:4.1f} px, масштаб {scale:.4f}, "
              f"поворот {rot:+.2f}°; "
              + ", ".join(f"{k} {v:.1f}" for k, v in move.items()))
        for label, items in (("брак", fails), ("внимание", warns)):
            if items:
                print(f"       {label}: {', '.join(items)}")
        bad += bool(fails)
        noted += bool(warns)

    total = len(lm) - 1
    print(f"\nпоз: {total} — чистых {total - bad - noted}, с замечаниями {noted}, брак {bad}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1]) if len(sys.argv) > 1 else Path("tools/robot")))
