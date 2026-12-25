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

# группы MediaPipe: неподвижное / веки / губы / брови / радужки
STATIC = [1, 4, 9, 6, 234, 93, 134, 361, 55, 105, 46, 285, 334, 276, 61, 291]
GROUPS = {
    "веки": [33, 133, 159, 145, 246, 161, 173, 157, 263, 362, 386, 374, 398, 372, 381],
    "губы": [0, 13, 14, 17, 78, 308, 37, 39, 40, 185, 267, 269],
    "брови": [55, 105, 46, 285, 334, 276, 336, 296, 98, 329, 45, 275],
    "радужки": [468, 473],
}
# какая группа должна двигаться на каком кадре; имена совпадают с целями рига
POSE_GROUP = {
    "blink": "веки", "blinkL": "веки", "blinkR": "веки", "squint": "веки", "lidUp": "веки",
    "aa": "губы", "open": "губы", "smile": "губы", "pucker": "губы", "wide": "губы",
    "press": "губы", "upperLip": "губы",
    "browUp": "брови", "browDown": "брови", "browInner": "брови", "frown": "брови",
}
# радужку в «утечку» не считаем: при закрытых веках глаз смещается физически
# (у Милы в blink на 16.9 px) — это учитывают кропом глаза, а не отбраковкой
LEAK_GROUPS = ("веки", "губы", "брови")
# Пороги калиброваны по тому, что уже работает в проде (rig Веры собран с её же
# кадров), а не по идеально сведённой съёмке:
#   Вера blink  — сдвиг 0.8 px, губы 3.0 px (утечка), сигнал век 15.5 px
#   Вера aa     — сдвиг 7.6 px, масштаб 1.0134, сигнал губ 14.0 px
#   Мила blink  — сдвиг 0.7 px, сигнал век 11.8 px, утечка в губы 0.5 px
#   Мила aa     — сдвиг 1.9 px, сигнал губ 13.6 px, утечка в брови 3.4 px
# Поэтому: WARN — «кадр кривоват, риг соберётся, но цель будет грязной»,
# FAIL — «в риг так брать нельзя».
WARN_SHIFT = 4.0
WARN_SCALE = 0.02
WARN_ROT = 0.8
WARN_LEAK = 4.0
FAIL_SHIFT = 12.0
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
        own = POSE_GROUP.get(pose)
        signal = move.get(own, 0.0) if own else 0.0
        leak = max((v for k, v in move.items() if k in LEAK_GROUPS and k != own), default=0.0)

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
            fails.append(f"сигнал всего {signal:.1f} px — выражение не читается")
        elif own and signal < MIN_SIGNAL:
            warns.append(f"слабый сигнал {signal:.1f} px")
        if leak > FAIL_LEAK:
            fails.append(f"утечка в чужую группу {leak:.1f} px")
        elif leak > WARN_LEAK:
            warns.append(f"утечка в чужую группу {leak:.1f} px")

        mark = "OK  " if not (warns or fails) else ("FAIL" if fails else "WARN")
        known = own or "группа не назначена"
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
